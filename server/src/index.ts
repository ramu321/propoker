import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { Server, Socket } from 'socket.io';
import { ClientEvents, JoinResponse, ServerEvents } from '../../src/app/poker/protocol';
import { MAX_MEMBERS, Room, Transport, sanitizeName } from './room';
import { RoomManager } from './rooms';
import { Store, UserRecord, createStore } from './store';
import { AuthService, deviceLabel } from './auth';

const PORT = Number(process.env.PORT) || 3000;
const STATIC_DIR = resolve(__dirname, '../../dist/holdem-poker/browser');
const ROOM_IDLE_MS = 15 * 60_000;

// ------------------------------------------------------------------ HTTP
// Serves the built Angular app in production so everything runs on one origin.

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

/**
 * Version of the app being served: a fingerprint of index.html (it names the hashed bundles, so
 * it changes with every build). Browsers compare it to spot a new deployment.
 */
function appVersion(): string {
  try {
    const html = readFileSync(join(STATIC_DIR, 'index.html'), 'utf8');
    // The main bundle's hashed name identifies the build; the page that loaded it can check itself.
    return html.match(/main-[A-Z0-9]+\.js/)?.[0] ?? createHash('sha1').update(html).digest('hex').slice(0, 12);
  } catch {
    return 'dev';
  }
}
const APP_VERSION = appVersion();

/**
 * Caching: index.html must never be cached (otherwise browsers keep loading the old app after a
 * deployment); the hashed bundles (main-AB12CD34.js) never change, so they can be cached forever.
 */
function cacheHeader(file: string): string {
  const name = file.split(/[\\/]/).pop() ?? '';
  if (name.endsWith('.html')) return 'no-cache, no-store, must-revalidate';
  if (/-[A-Z0-9]{8}\.(js|css)$/.test(name)) return 'public, max-age=31536000, immutable';
  return 'public, max-age=3600';
}

const http = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: manager?.rooms.size ?? 0 }));
    return;
  }
  if (url.pathname === '/version') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ version: APP_VERSION }));
    return;
  }
  if (url.pathname === '/ice-servers') {
    // Lets you configure a TURN server via env without rebuilding the client.
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(iceServers()));
    return;
  }
  if (!existsSync(STATIC_DIR)) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('Poker server running. Build the client (npm run build) or use `ng serve` with the proxy.');
    return;
  }
  const safe = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(STATIC_DIR, safe);
  if (!file.startsWith(STATIC_DIR) || !existsSync(file) || statSync(file).isDirectory()) {
    if (url.pathname.startsWith('/sounds/')) {
      res.writeHead(404);
      res.end();
      return;
    }
    file = join(STATIC_DIR, 'index.html'); // SPA fallback
  }
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': cacheHeader(file) });
  createReadStream(file).pipe(res);
});

function iceServers() {
  const servers: { urls: string | string[]; username?: string; credential?: string }[] = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];
  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL.split(','),
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_PASSWORD,
    });
  }
  return servers;
}

// ------------------------------------------------------------- Socket.IO

const io = new Server<ClientEvents, ServerEvents>(http, {
  maxHttpBufferSize: 200_000, // room for a small profile photo
  cors: { origin: process.env.CORS_ORIGIN?.split(',') ?? true },
});

const transport: Transport = {
  sendState: (socketId, view) => io.to(socketId).emit('room:state', view),
  sendPhotos: (socketId, photos) => io.to(socketId).emit('room:photos', photos),
  peerLeft: (roomKey, peerId) => io.to(roomKey).emit('rtc:peer-left', peerId),
  closed: (socketId, reason) => io.to(socketId).emit('room:closed', reason),
};

let manager: RoomManager;
let store: Store;
let auth: AuthService;

/** Identify the client for PIN-attempt limiting (Render puts the real IP in x-forwarded-for). */
function clientKey(socket: Socket<ClientEvents, ServerEvents>): string {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  const ip = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return ip || socket.handshake.address || socket.id;
}

io.on('connection', (socket: Socket<ClientEvents, ServerEvents>) => {
  let room: Room | null = null;
  let memberId: string | null = null;
  /** Signed-in account on this connection (null = guest). */
  let user: UserRecord | null = null;
  let authToken: string | null = null;

  const enter = async (r: Room, name: string, avatar: string, token: string | undefined, photo?: string | null, watch = false): Promise<JoinResponse> => {
    if (room && memberId) room.disconnect(memberId, socket.id);
    // Signed-in players play under their account: same seat on every device, chips restored.
    const chips = user ? await store.getStack(r.key, user.id) : null;
    const member = user
      ? r.join(socket.id, user.displayName, user.avatar, token, user.photo, { userId: user.id, chips, watch })
      : r.join(socket.id, name, avatar, token, photo, { watch });
    if (!member) return { ok: false, error: `This room is full (${MAX_MEMBERS} people max, including those watching)` };
    room = r;
    memberId = member.id;
    socket.join(r.key);
    if (user) {
      user.lastRoom = { key: r.key, name: r.id, named: r.named };
      void store.updateUser(user.id, { lastRoom: user.lastRoom }).catch(() => {});
      if (r.named) void store.touchUserRoom(user.id, r.key).catch(() => {});
    }
    // The newcomer opens WebRTC connections to everyone already connected.
    const peers = r.connectedMembers().filter(m => m.id !== member.id).map(m => m.id);
    return { ok: true, roomId: r.id, named: r.named, playerId: member.id, token: member.token, peers };
  };

  socket.on('room:create', async (req, ack) => {
    if (typeof ack !== 'function') return;
    try {
      let r: Room;
      if (req?.roomName?.trim()) {
        const res = await manager.createNamed(req.roomName, req.pin, req.settings);
        if (!res.ok) return ack(res);
        r = res.room;
      } else {
        r = manager.createQuick(req?.settings);
      }
      // Everyone comes in watching and picks a chair (the table shows 10 with Sit buttons).
      ack(await enter(r, sanitizeName(req?.name), String(req?.avatar ?? ''), undefined, req?.photo, true));
    } catch (err) {
      console.error('room:create failed', err);
      ack({ ok: false, error: 'Could not create the room — please try again' });
    }
  });

  socket.on('room:join', async (req, ack) => {
    if (typeof ack !== 'function') return;
    try {
      const res = await manager.open(String(req?.roomId ?? ''), {
        pin: req?.pin, token: req?.token, clientKey: clientKey(socket), userId: user?.id,
      });
      if (!res.ok) return ack(res);
      ack(await enter(res.room, sanitizeName(req.name), String(req.avatar ?? ''), req.token, req.photo, req.watch === true));
    } catch (err) {
      console.error('room:join failed', err);
      ack({ ok: false, error: 'Could not join the room — please try again' });
    }
  });

  socket.on('room:leave', () => {
    if (room && memberId) {
      socket.leave(room.key);
      room.leave(memberId);
    }
    room = memberId = null;
    // Leaving on purpose: don't bring them back here automatically next time.
    if (user) {
      user.lastRoom = null;
      void store.updateUser(user.id, { lastRoom: null }).catch(() => {});
    }
  });

  // ---------------------------------------------------------------- accounts

  const accountFor = async (u: UserRecord) => auth.toAccount(u, !!u.lastRoom && (await manager.exists(u.lastRoom.key)));

  socket.on('auth:register', async (req, ack) => {
    if (typeof ack !== 'function') return;
    try {
      const res = await auth.register(req, deviceLabel(socket.handshake.headers['user-agent'] as string | undefined));
      if (!res.ok) return ack(res);
      user = res.user;
      authToken = res.token;
      ack({ ok: true, account: res.account, token: res.token });
    } catch (err) {
      console.error('auth:register failed', err);
      ack({ ok: false, error: 'Could not create the account — please try again' });
    }
  });

  socket.on('auth:login', async (req, ack) => {
    if (typeof ack !== 'function') return;
    try {
      const res = await auth.login(req, clientKey(socket), deviceLabel(socket.handshake.headers['user-agent'] as string | undefined));
      if (!res.ok) return ack(res);
      user = res.user;
      authToken = res.token;
      ack({ ok: true, account: await accountFor(res.user), token: res.token });
    } catch (err) {
      console.error('auth:login failed', err);
      ack({ ok: false, error: 'Could not log in — please try again' });
    }
  });

  socket.on('auth:resume', async (token, ack) => {
    if (typeof ack !== 'function') return;
    try {
      const u = await auth.resume(token);
      if (!u) return ack({ ok: false, error: 'Please log in again' });
      user = u;
      authToken = token;
      ack({ ok: true, account: await accountFor(u) });
    } catch (err) {
      console.error('auth:resume failed', err);
      ack({ ok: false, error: 'Could not restore your login' });
    }
  });

  socket.on('auth:logout', () => {
    void auth.logout(authToken).catch(() => {});
    user = null;
    authToken = null;
  });

  socket.on('auth:devices', async ack => {
    if (typeof ack !== 'function') return;
    if (!user) return ack({ error: 'Not logged in' });
    ack({ devices: await auth.devices(user.id, authToken) });
  });

  socket.on('auth:logout-others', async ack => {
    if (typeof ack !== 'function') return;
    if (!user) return ack({ ok: false });
    await auth.logoutOthers(user.id, authToken);
    ack({ ok: true });
  });

  socket.on('auth:profile', async (p, ack) => {
    if (typeof ack !== 'function') return;
    if (!user) return ack({ ok: false, error: 'Not logged in' });
    const updated = await auth.updateProfile(user.id, p ?? {});
    if (!updated) return ack({ ok: false, error: 'Account not found' });
    user = updated;
    if (room && memberId) room.updateProfile(memberId, { name: updated.displayName, avatar: updated.avatar, photo: updated.photo });
    ack({ ok: true, account: await accountFor(updated) });
  });

  socket.on('auth:my-rooms', async ack => {
    if (typeof ack !== 'function') return;
    if (!user) return ack({ error: 'Not logged in' });
    try {
      const rows = await store.listUserRooms(user.id, 30);
      ack({
        rooms: rows.map(r => {
          const live = manager.liveInfo(r.roomKey);
          return { roomId: r.roomName, lastAt: r.lastAt, online: live.online.length, players: live.online.slice(0, 10), playing: live.playing, paused: live.paused };
        }),
      });
    } catch (err) {
      console.error('auth:my-rooms failed', err);
      ack({ error: 'Could not load your rooms' });
    }
  });

  socket.on('auth:forget-room', async (roomId, ack) => {
    if (typeof ack !== 'function') return;
    if (!user) return ack({ ok: false });
    await store.removeUserRoom(user.id, String(roomId ?? '').trim().toLowerCase()).catch(() => {});
    ack({ ok: true });
  });

  socket.on('auth:my-hands', async ack => {
    if (typeof ack !== 'function') return;
    if (!user) return ack({ error: 'Not logged in' });
    const me = user.id;
    const hands = await store.listUserHands(me, 300);
    ack({
      youId: me,
      hands: hands.map(h => ({
        ...h,
        players: h.players.map(p => ({ ...p, cards: p.userId === me || p.showed ? p.cards : p.cards.map(() => null) })),
      })),
    });
  });

  socket.on('game:start', () => {
    const err = room && memberId ? room.start(memberId) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });

  socket.on('game:act', action => {
    const err = room && memberId ? room.act(memberId, action) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });

  socket.on('game:rebuy', () => room && memberId && room.rebuy(memberId));
  socket.on('game:show', () => {
    const err = room && memberId ? room.showCards(memberId) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });
  socket.on('admin:pause', paused => {
    const err = room && memberId ? room.pause(memberId, !!paused) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });
  socket.on('seat:sit', chair => {
    const seatNo = Number.isInteger(chair) ? Number(chair) : undefined;
    const err = room && memberId ? room.sitDown(memberId, seatNo) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });
  socket.on('seat:stand', () => {
    const err = room && memberId ? room.standUp(memberId) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });

  socket.on('admin:timing', t => {
    if (!room || !memberId || !t || typeof t !== 'object') return;
    const err = room.setTiming(memberId, {
      handDelaySeconds: t.handDelaySeconds === undefined ? undefined : Number(t.handDelaySeconds),
      turnSeconds: t.turnSeconds === undefined ? undefined : Number(t.turnSeconds),
    });
    if (err) socket.emit('room:error', err);
  });

  socket.on('admin:theme', theme => {
    const err = room && memberId ? room.setTheme(memberId, String(theme ?? '')) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });
  socket.on('profile:update', p => room && memberId && p && room.updateProfile(memberId, p));
  socket.on('admin:reset', changes => {
    const err = room && memberId ? room.reset(memberId, changes ?? {}) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });
  socket.on('chat:send', text => room && memberId && room.sendChat(memberId, String(text ?? '')));
  socket.on('media:state', state => room && memberId && room.setMedia(memberId, state));

  socket.on('room:change-pin', async (pin, ack) => {
    if (typeof ack !== 'function') return;
    if (!room || !memberId) return ack({ ok: false, error: 'Not in a room' });
    const res = await manager.changePin(room, String(pin ?? ''));
    if (res.ok) room.engine.addLog(`${room.members.get(memberId)?.name ?? 'Someone'} changed the room PIN`);
    if (res.ok) room.broadcast();
    ack(res.ok ? { ok: true } : { ok: false, error: res.error });
  });

  socket.on('room:delete', async ack => {
    if (typeof ack !== 'function') return;
    if (!room || !memberId) return ack({ ok: false, error: 'Not in a room' });
    if (!room.named) return ack({ ok: false, error: 'Only permanent rooms can be deleted' });
    const by = room.members.get(memberId)?.name ?? 'A player';
    const key = room.key;
    room = memberId = null;
    await manager.deleteNamed(key, `${by} deleted this room`);
    ack({ ok: true });
  });

  socket.on('owner:delete-room', async (req, ack) => {
    if (typeof ack !== 'function') return;
    try {
      ack(await manager.ownerDelete(String(req?.name ?? ''), String(req?.adminKey ?? ''), clientKey(socket)));
    } catch (err) {
      console.error('owner:delete-room failed', err);
      ack({ ok: false, error: 'Could not delete the room' });
    }
  });

  socket.on('history:get', async (req, ack) => {
    if (typeof ack !== 'function') return;
    if (!room || !memberId) return ack({ error: 'Not in a room' });
    try {
      ack(await room.history(memberId, req?.sessionId));
    } catch (err) {
      console.error('history:get failed', err);
      ack({ error: 'Could not load hand history' });
    }
  });

  // WebRTC signaling relay: forward offers/answers/ICE to the target peer only.
  socket.on('rtc:signal', signal => {
    if (!room || !memberId || !signal?.peer) return;
    const target = room.members.get(signal.peer);
    if (target?.socketId) {
      io.to(target.socketId).emit('rtc:signal', { peer: memberId, data: signal.data });
    }
  });

  socket.on('disconnect', () => {
    if (room && memberId) room.disconnect(memberId, socket.id);
  });
});

async function main(): Promise<void> {
  store = await createStore();
  auth = new AuthService(store);
  manager = new RoomManager(store, transport, undefined, process.env.ADMIN_KEY ?? '');
  if (!process.env.ADMIN_KEY) console.log('♠ Owner tools off — set ADMIN_KEY to delete rooms whose PIN was forgotten');
  console.log(`♠ Storage: ${store.kind === 'postgres' ? 'Postgres (DATABASE_URL)' : `${store.kind} — set DATABASE_URL to keep rooms and hands across restarts`}`);
  // Drop idle rooms from memory (permanent rooms come back from storage on the next visit).
  setInterval(() => manager.cleanup(ROOM_IDLE_MS), 60_000).unref();
  // Saved state of quick tables nobody has used for a day is cleaned up (permanent rooms are kept).
  setInterval(() => void store.pruneLiveStates(24 * 60 * 60_000).catch(() => {}), 60 * 60_000).unref();
  http.listen(PORT, () => console.log(`♠ Poker server on http://localhost:${PORT}`));
}

main().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
