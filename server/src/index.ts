import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { Server, Socket } from 'socket.io';
import { ClientEvents, JoinResponse, ServerEvents } from '../../src/app/poker/protocol';
import { MAX_PLAYERS, Room, Transport, newRoomCode, sanitizeName, validateSettings } from './room';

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

const http = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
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
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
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

const rooms = new Map<string, Room>();

const transport: Transport = {
  sendState: (socketId, view) => io.to(socketId).emit('room:state', view),
  sendPhotos: (socketId, photos) => io.to(socketId).emit('room:photos', photos),
  peerLeft: (roomId, peerId) => io.to(roomId).emit('rtc:peer-left', peerId),
};

io.on('connection', (socket: Socket<ClientEvents, ServerEvents>) => {
  let room: Room | null = null;
  let memberId: string | null = null;

  const enter = (r: Room, name: string, avatar: string, token: string | undefined, photo?: string | null): JoinResponse => {
    if (room && memberId) room.disconnect(memberId, socket.id);
    const member = r.join(socket.id, name, avatar, token, photo);
    if (!member) return { ok: false, error: `Table is full (${MAX_PLAYERS} players max)` };
    room = r;
    memberId = member.id;
    socket.join(r.id);
    // The newcomer opens WebRTC connections to everyone already connected.
    const peers = r.connectedMembers().filter(m => m.id !== member.id).map(m => m.id);
    return { ok: true, roomId: r.id, playerId: member.id, token: member.token, peers };
  };

  socket.on('room:create', (req, ack) => {
    if (typeof ack !== 'function') return;
    const id = newRoomCode(new Set(rooms.keys()));
    const r = new Room(id, validateSettings(req?.settings), transport);
    rooms.set(id, r);
    ack(enter(r, sanitizeName(req?.name), String(req?.avatar ?? ''), undefined, req?.photo));
  });

  socket.on('room:join', (req, ack) => {
    if (typeof ack !== 'function') return;
    const r = rooms.get(String(req?.roomId ?? '').toUpperCase());
    if (!r) return ack({ ok: false, error: 'Room not found — check the code or create a new table' });
    ack(enter(r, sanitizeName(req.name), String(req.avatar ?? ''), req.token, req.photo));
  });

  socket.on('room:leave', () => {
    if (room && memberId) {
      socket.leave(room.id);
      room.leave(memberId);
    }
    room = memberId = null;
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
  socket.on('admin:pause', paused => {
    const err = room && memberId ? room.pause(memberId, !!paused) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });
  socket.on('profile:update', p => room && memberId && p && room.updateProfile(memberId, p));
  socket.on('admin:reset', changes => {
    const err = room && memberId ? room.reset(memberId, changes ?? {}) : 'Not in a room';
    if (err) socket.emit('room:error', err);
  });
  socket.on('chat:send', text => room && memberId && room.sendChat(memberId, String(text ?? '')));
  socket.on('media:state', state => room && memberId && room.setMedia(memberId, state));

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

// Clean up abandoned rooms.
setInterval(() => {
  for (const [id, r] of rooms) {
    if (r.isEmpty && Date.now() - r.lastActivity > ROOM_IDLE_MS) {
      r.dispose();
      rooms.delete(id);
    }
  }
}, 60_000).unref();

http.listen(PORT, () => console.log(`♠ Poker server on http://localhost:${PORT}`));
