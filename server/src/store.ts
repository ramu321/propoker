import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RoomSettings, SessionSummary, StoredHand } from '../../src/app/poker/protocol';

/** A permanent, named room such as /AllInAmigos. */
export interface RoomRecord {
  /** Lower-case URL key, e.g. "allinamigos". */
  slug: string;
  /** Name as the creator typed it, e.g. "AllInAmigos". */
  name: string;
  /** "scrypt$<salt>$<hash>" — the PIN itself is never stored. */
  pinHash: string;
  settings: RoomSettings;
  createdAt: number;
}

/** A registered player account. */
export interface UserRecord {
  id: string;
  /** Lower-case login name (unique). */
  username: string;
  displayName: string;
  /** "scrypt$<salt>$<hash>" — the password itself is never stored. */
  passwordHash: string;
  avatar: string;
  photo: string | null;
  createdAt: number;
  /** The table the player was last seated at (for "back where you left off"). */
  lastRoom: { key: string; name: string; named: boolean } | null;
}

/** A signed-in device (login token), stored hashed. */
export interface TokenRecord {
  tokenHash: string;
  userId: string;
  device: string;
  createdAt: number;
  lastUsedAt: number;
}

/** A permanent room in a player's "My rooms" list. */
export interface UserRoom {
  roomKey: string;
  roomName: string;
  lastAt: number;
}

export type UserPatch = Partial<Pick<UserRecord, 'displayName' | 'avatar' | 'photo' | 'lastRoom'>>;

export interface SessionRecord {
  id: string;
  roomKey: string;
  roomName: string;
  startedAt: number;
}

/** Where rooms, sessions and hands are kept. */
export interface Store {
  readonly kind: 'postgres' | 'file' | 'memory';
  init(): Promise<void>;
  getRoom(slug: string): Promise<RoomRecord | null>;
  /** Returns false if the name is already taken. */
  createRoom(room: RoomRecord): Promise<boolean>;
  updateRoomSettings(slug: string, settings: RoomSettings): Promise<void>;
  updateRoomPin(slug: string, pinHash: string): Promise<void>;
  /** Delete a permanent room together with all its sessions and saved hands. */
  deleteRoom(slug: string): Promise<boolean>;
  createSession(s: SessionRecord): Promise<void>;
  endSession(id: string, endedAt: number): Promise<void>;
  saveHand(hand: StoredHand): Promise<void>;
  listSessions(roomKey: string, limit: number): Promise<SessionSummary[]>;
  listHands(sessionId: string, limit: number): Promise<StoredHand[]>;

  // accounts
  createUser(user: UserRecord): Promise<boolean>;
  getUserById(id: string): Promise<UserRecord | null>;
  getUserByUsername(username: string): Promise<UserRecord | null>;
  updateUser(id: string, patch: UserPatch): Promise<void>;
  /** Login tokens (one per signed-in device) are stored hashed. */
  saveToken(tokenHash: string, userId: string, device: string): Promise<void>;
  getToken(tokenHash: string): Promise<TokenRecord | null>;
  touchToken(tokenHash: string): Promise<void>;
  deleteToken(tokenHash: string): Promise<void>;
  listTokens(userId: string): Promise<TokenRecord[]>;
  /** Log out every device of a user, optionally keeping one. */
  deleteUserTokens(userId: string, exceptHash?: string): Promise<void>;
  /** Chip stacks of signed-in players per room, so they get their seat back after a restart. */
  saveStacks(roomKey: string, rows: { userId: string; chips: number }[]): Promise<void>;
  getStack(roomKey: string, userId: string): Promise<number | null>;
  clearStacks(roomKey: string): Promise<void>;
  /** Permanent rooms a signed-in player has joined ("My rooms"), most recent first. */
  touchUserRoom(userId: string, roomKey: string): Promise<void>;
  listUserRooms(userId: string, limit: number): Promise<UserRoom[]>;
  hasUserRoom(userId: string, roomKey: string): Promise<boolean>;
  removeUserRoom(userId: string, roomKey: string): Promise<void>;
  /** Most recent hands a player took part in, across all rooms. */
  listUserHands(userId: string, limit: number): Promise<StoredHand[]>;

  /** Live table state (saved after every change) so a restart continues the game mid-hand. */
  saveLiveState(roomKey: string, named: boolean, state: unknown): Promise<void>;
  loadLiveState(roomKey: string): Promise<unknown | null>;
  deleteLiveState(roomKey: string): Promise<void>;
  /** Remove saved state of quick (non-permanent) tables idle for longer than maxAgeMs. */
  pruneLiveStates(maxAgeMs: number): Promise<void>;
}

// ------------------------------------------------------------------ memory

/** Keeps everything in memory. Base for FileStore; also used by tests. */
export class MemoryStore implements Store {
  readonly kind: Store['kind'] = 'memory';
  protected rooms = new Map<string, RoomRecord>();
  protected sessions = new Map<string, SessionSummary>();
  protected hands = new Map<string, StoredHand[]>();
  protected users = new Map<string, UserRecord>();
  protected tokens = new Map<string, TokenRecord>();
  protected stacks = new Map<string, number>(); // `${roomKey}|${userId}` -> chips
  protected live = new Map<string, { named: boolean; state: unknown; updatedAt: number }>();
  protected userRooms = new Map<string, number>(); // `${userId}|${roomKey}` -> last joined (ms)

  async touchUserRoom(userId: string, roomKey: string): Promise<void> {
    this.userRooms.set(`${userId}|${roomKey}`, Date.now());
    await this.persistUserRooms();
  }

  async listUserRooms(userId: string, limit: number): Promise<UserRoom[]> {
    const out: UserRoom[] = [];
    for (const [k, lastAt] of this.userRooms) {
      if (!k.startsWith(`${userId}|`)) continue;
      const roomKey = k.slice(userId.length + 1);
      const rec = this.rooms.get(roomKey);
      if (rec) out.push({ roomKey, roomName: rec.name, lastAt });
    }
    return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, limit);
  }

  async hasUserRoom(userId: string, roomKey: string): Promise<boolean> {
    return this.userRooms.has(`${userId}|${roomKey}`);
  }

  async removeUserRoom(userId: string, roomKey: string): Promise<void> {
    if (this.userRooms.delete(`${userId}|${roomKey}`)) await this.persistUserRooms();
  }

  async saveLiveState(roomKey: string, named: boolean, state: unknown): Promise<void> {
    this.live.set(roomKey, { named, state, updatedAt: Date.now() });
    await this.persistLive();
  }

  async loadLiveState(roomKey: string): Promise<unknown | null> {
    const v = this.live.get(roomKey);
    return v ? structuredClone(v.state) : null;
  }

  async deleteLiveState(roomKey: string): Promise<void> {
    if (this.live.delete(roomKey)) await this.persistLive();
  }

  async pruneLiveStates(maxAgeMs: number): Promise<void> {
    let changed = false;
    for (const [k, v] of this.live) {
      if (!v.named && Date.now() - v.updatedAt > maxAgeMs) {
        this.live.delete(k);
        changed = true;
      }
    }
    if (changed) await this.persistLive();
  }

  async init(): Promise<void> {}

  async createUser(user: UserRecord): Promise<boolean> {
    if ([...this.users.values()].some(u => u.username === user.username)) return false;
    this.users.set(user.id, { ...user });
    await this.persistUsers();
    return true;
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    const u = this.users.get(id);
    return u ? { ...u } : null;
  }

  async getUserByUsername(username: string): Promise<UserRecord | null> {
    const u = [...this.users.values()].find(x => x.username === username);
    return u ? { ...u } : null;
  }

  async updateUser(id: string, patch: UserPatch): Promise<void> {
    const u = this.users.get(id);
    if (!u) return;
    Object.assign(u, patch);
    await this.persistUsers();
  }

  async saveToken(tokenHash: string, userId: string, device: string): Promise<void> {
    const now = Date.now();
    this.tokens.set(tokenHash, { tokenHash, userId, device, createdAt: now, lastUsedAt: now });
    await this.persistTokens();
  }

  async getToken(tokenHash: string): Promise<TokenRecord | null> {
    const t = this.tokens.get(tokenHash);
    return t ? { ...t } : null;
  }

  async touchToken(tokenHash: string): Promise<void> {
    const t = this.tokens.get(tokenHash);
    if (!t) return;
    t.lastUsedAt = Date.now();
    await this.persistTokens();
  }

  async deleteToken(tokenHash: string): Promise<void> {
    this.tokens.delete(tokenHash);
    await this.persistTokens();
  }

  async listTokens(userId: string): Promise<TokenRecord[]> {
    return [...this.tokens.values()].filter(t => t.userId === userId).map(t => ({ ...t })).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }

  async deleteUserTokens(userId: string, exceptHash?: string): Promise<void> {
    for (const [k, t] of this.tokens) if (t.userId === userId && k !== exceptHash) this.tokens.delete(k);
    await this.persistTokens();
  }

  async saveStacks(roomKey: string, rows: { userId: string; chips: number }[]): Promise<void> {
    if (!rows.length) return;
    for (const r of rows) this.stacks.set(`${roomKey}|${r.userId}`, r.chips);
    await this.persistStacks();
  }

  async getStack(roomKey: string, userId: string): Promise<number | null> {
    return this.stacks.get(`${roomKey}|${userId}`) ?? null;
  }

  async clearStacks(roomKey: string): Promise<void> {
    for (const k of [...this.stacks.keys()]) if (k.startsWith(`${roomKey}|`)) this.stacks.delete(k);
    await this.persistStacks();
  }

  async listUserHands(userId: string, limit: number): Promise<StoredHand[]> {
    return [...this.hands.values()].flat()
      .filter(h => h.players.some(p => p.userId === userId))
      .sort((a, b) => b.endedAt - a.endedAt)
      .slice(0, limit);
  }

  async getRoom(slug: string): Promise<RoomRecord | null> {
    return this.rooms.get(slug) ?? null;
  }

  async createRoom(room: RoomRecord): Promise<boolean> {
    if (this.rooms.has(room.slug)) return false;
    this.rooms.set(room.slug, room);
    await this.persistRooms();
    return true;
  }

  async updateRoomSettings(slug: string, settings: RoomSettings): Promise<void> {
    const r = this.rooms.get(slug);
    if (!r) return;
    r.settings = settings;
    await this.persistRooms();
  }

  async updateRoomPin(slug: string, pinHash: string): Promise<void> {
    const r = this.rooms.get(slug);
    if (!r) return;
    r.pinHash = pinHash;
    await this.persistRooms();
  }

  async deleteRoom(slug: string): Promise<boolean> {
    const existed = this.rooms.delete(slug);
    for (const [id, s] of this.sessions) {
      if (s.roomKey === slug) {
        this.sessions.delete(id);
        this.hands.delete(id);
      }
    }
    await this.persistRooms();
    await this.persistSessions();
    await this.persistAllHands();
    await this.clearStacks(slug);
    await this.deleteLiveState(slug);
    for (const k of [...this.userRooms.keys()]) if (k.endsWith(`|${slug}`)) this.userRooms.delete(k);
    await this.persistUserRooms();
    return existed;
  }

  async createSession(s: SessionRecord): Promise<void> {
    this.sessions.set(s.id, { ...s, endedAt: null, handCount: 0 });
    await this.persistSessions();
  }

  async endSession(id: string, endedAt: number): Promise<void> {
    const s = this.sessions.get(id);
    if (!s) return;
    s.endedAt = endedAt;
    await this.persistSessions();
  }

  async saveHand(hand: StoredHand): Promise<void> {
    const list = this.hands.get(hand.sessionId) ?? [];
    list.push(hand);
    this.hands.set(hand.sessionId, list);
    const s = this.sessions.get(hand.sessionId);
    if (s) s.handCount++;
    await this.persistHand(hand);
    await this.persistSessions();
  }

  async listSessions(roomKey: string, limit: number): Promise<SessionSummary[]> {
    return [...this.sessions.values()]
      .filter(s => s.roomKey === roomKey)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit);
  }

  async listHands(sessionId: string, limit: number): Promise<StoredHand[]> {
    return (this.hands.get(sessionId) ?? []).slice(-limit);
  }

  protected async persistRooms(): Promise<void> {}
  protected async persistSessions(): Promise<void> {}
  protected async persistHand(_hand: StoredHand): Promise<void> {}
  protected async persistAllHands(): Promise<void> {}
  protected async persistUsers(): Promise<void> {}
  protected async persistTokens(): Promise<void> {}
  protected async persistStacks(): Promise<void> {}
  protected async persistLive(): Promise<void> {}
  protected async persistUserRooms(): Promise<void> {}
}

// -------------------------------------------------------------------- file

/**
 * JSON files on local disk. Good for local development. On Render's free plan the disk is
 * wiped on every restart/redeploy, so use Postgres (DATABASE_URL) in production.
 */
export class FileStore extends MemoryStore {
  override readonly kind = 'file' as const;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private dir: string) {
    super();
  }

  override async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const read = async <T>(file: string, fallback: T): Promise<T> => {
      const path = join(this.dir, file);
      if (!existsSync(path)) return fallback;
      try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; }
    };
    for (const r of await read<RoomRecord[]>('rooms.json', [])) this.rooms.set(r.slug, r);
    for (const s of await read<SessionSummary[]>('sessions.json', [])) this.sessions.set(s.id, s);
    for (const u of await read<UserRecord[]>('users.json', [])) this.users.set(u.id, u);
    for (const [k, v] of Object.entries(await read<Record<string, TokenRecord | string>>('tokens.json', {}))) {
      // Older files stored just the user id.
      this.tokens.set(k, typeof v === 'string' ? { tokenHash: k, userId: v, device: 'Unknown device', createdAt: 0, lastUsedAt: Date.now() } : v);
    }
    for (const [k, v] of Object.entries(await read<Record<string, number>>('stacks.json', {}))) this.stacks.set(k, v);
    for (const [k, v] of Object.entries(await read<Record<string, { named: boolean; state: unknown; updatedAt: number }>>('live.json', {}))) this.live.set(k, v);
    for (const [k, v] of Object.entries(await read<Record<string, number>>('user-rooms.json', {}))) this.userRooms.set(k, v);
    const handsPath = join(this.dir, 'hands.jsonl');
    if (existsSync(handsPath)) {
      for (const line of (await readFile(handsPath, 'utf8')).split('\n')) {
        if (!line.trim()) continue;
        try {
          const h = JSON.parse(line) as StoredHand;
          const list = this.hands.get(h.sessionId) ?? [];
          list.push(h);
          this.hands.set(h.sessionId, list);
        } catch { /* skip corrupt line */ }
      }
    }
  }

  /** Writes run one at a time so files never interleave. */
  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  protected override persistRooms(): Promise<void> {
    return this.enqueue(() => writeFile(join(this.dir, 'rooms.json'), JSON.stringify([...this.rooms.values()], null, 2)));
  }

  protected override persistSessions(): Promise<void> {
    return this.enqueue(() => writeFile(join(this.dir, 'sessions.json'), JSON.stringify([...this.sessions.values()])));
  }

  protected override persistHand(hand: StoredHand): Promise<void> {
    return this.enqueue(() => appendFile(join(this.dir, 'hands.jsonl'), JSON.stringify(hand) + '\n'));
  }

  protected override persistUsers(): Promise<void> {
    return this.enqueue(() => writeFile(join(this.dir, 'users.json'), JSON.stringify([...this.users.values()])));
  }

  protected override persistTokens(): Promise<void> {
    return this.enqueue(() => writeFile(join(this.dir, 'tokens.json'), JSON.stringify(Object.fromEntries(this.tokens))));
  }

  protected override persistStacks(): Promise<void> {
    return this.enqueue(() => writeFile(join(this.dir, 'stacks.json'), JSON.stringify(Object.fromEntries(this.stacks))));
  }

  protected override persistLive(): Promise<void> {
    return this.enqueue(() => writeFile(join(this.dir, 'live.json'), JSON.stringify(Object.fromEntries(this.live))));
  }

  protected override persistUserRooms(): Promise<void> {
    return this.enqueue(() => writeFile(join(this.dir, 'user-rooms.json'), JSON.stringify(Object.fromEntries(this.userRooms))));
  }

  protected override persistAllHands(): Promise<void> {
    const lines = [...this.hands.values()].flat().map(h => JSON.stringify(h) + '\n').join('');
    return this.enqueue(() => writeFile(join(this.dir, 'hands.jsonl'), lines));
  }
}

// ---------------------------------------------------------------- postgres

interface PgPool {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

/** Postgres (e.g. a free Neon database). Tables are created automatically. */
export class PostgresStore implements Store {
  readonly kind = 'postgres' as const;
  private pool!: PgPool;

  constructor(private url: string) {}

  async init(): Promise<void> {
    const mod: any = await import('pg');
    const Pool = mod.Pool ?? mod.default?.Pool;
    this.pool = new Pool({
      connectionString: this.url,
      max: 5,
      idleTimeoutMillis: 30_000,
      // Hosted Postgres (Neon etc.) needs TLS — their URLs say sslmode=require. A database on the
      // same server (Docker "db" container, localhost) doesn't. PGSSL=require|disable overrides.
      ssl: wantsTls(this.url) ? { rejectUnauthorized: false } : undefined,
    });
    await this.pool.query(`
      create table if not exists poker_rooms (
        slug text primary key,
        name text not null,
        pin_hash text not null,
        settings jsonb not null,
        created_at timestamptz not null default now()
      );
      create table if not exists poker_sessions (
        id text primary key,
        room_key text not null,
        room_name text not null,
        started_at timestamptz not null,
        ended_at timestamptz,
        hand_count integer not null default 0
      );
      create index if not exists poker_sessions_room_idx on poker_sessions (room_key, started_at desc);
      create table if not exists poker_hands (
        id text primary key,
        session_id text not null references poker_sessions(id) on delete cascade,
        room_key text not null,
        hand_number integer not null,
        ended_at timestamptz not null,
        data jsonb not null
      );
      create index if not exists poker_hands_session_idx on poker_hands (session_id, hand_number);
      alter table poker_hands add column if not exists user_ids text[] not null default '{}';
      create index if not exists poker_hands_users_idx on poker_hands using gin (user_ids);
      create table if not exists poker_users (
        id text primary key,
        username text not null unique,
        display_name text not null,
        password_hash text not null,
        avatar text not null default '',
        photo text,
        last_room jsonb,
        created_at timestamptz not null default now()
      );
      create table if not exists poker_tokens (
        token_hash text primary key,
        user_id text not null references poker_users(id) on delete cascade,
        created_at timestamptz not null default now()
      );
      alter table poker_tokens add column if not exists device text not null default 'Unknown device';
      alter table poker_tokens add column if not exists last_used_at timestamptz not null default now();
      create index if not exists poker_tokens_user_idx on poker_tokens (user_id);
      create table if not exists poker_live (
        room_key text primary key,
        named boolean not null default false,
        data jsonb not null,
        updated_at timestamptz not null default now()
      );
      create table if not exists poker_stacks (
        room_key text not null,
        user_id text not null,
        chips integer not null,
        updated_at timestamptz not null default now(),
        primary key (room_key, user_id)
      );
      create table if not exists poker_user_rooms (
        user_id text not null,
        room_key text not null,
        last_at timestamptz not null default now(),
        primary key (user_id, room_key)
      );
    `);
  }

  async getRoom(slug: string): Promise<RoomRecord | null> {
    const { rows } = await this.pool.query('select * from poker_rooms where slug = $1', [slug]);
    const r = rows[0];
    return r
      ? { slug: r.slug, name: r.name, pinHash: r.pin_hash, settings: r.settings, createdAt: new Date(r.created_at).getTime() }
      : null;
  }

  async createRoom(room: RoomRecord): Promise<boolean> {
    const res = await this.pool.query(
      `insert into poker_rooms (slug, name, pin_hash, settings, created_at)
       values ($1, $2, $3, $4, to_timestamp($5 / 1000.0)) on conflict (slug) do nothing`,
      [room.slug, room.name, room.pinHash, JSON.stringify(room.settings), room.createdAt],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async updateRoomSettings(slug: string, settings: RoomSettings): Promise<void> {
    await this.pool.query('update poker_rooms set settings = $2 where slug = $1', [slug, JSON.stringify(settings)]);
  }

  async updateRoomPin(slug: string, pinHash: string): Promise<void> {
    await this.pool.query('update poker_rooms set pin_hash = $2 where slug = $1', [slug, pinHash]);
  }

  async deleteRoom(slug: string): Promise<boolean> {
    await this.pool.query('delete from poker_live where room_key = $1', [slug]);
    await this.pool.query('delete from poker_stacks where room_key = $1', [slug]);
    await this.pool.query('delete from poker_user_rooms where room_key = $1', [slug]);
    await this.pool.query('delete from poker_hands where room_key = $1', [slug]);
    await this.pool.query('delete from poker_sessions where room_key = $1', [slug]);
    const res = await this.pool.query('delete from poker_rooms where slug = $1', [slug]);
    return (res.rowCount ?? 0) > 0;
  }

  async createSession(s: SessionRecord): Promise<void> {
    await this.pool.query(
      `insert into poker_sessions (id, room_key, room_name, started_at)
       values ($1, $2, $3, to_timestamp($4 / 1000.0)) on conflict (id) do nothing`,
      [s.id, s.roomKey, s.roomName, s.startedAt],
    );
  }

  async endSession(id: string, endedAt: number): Promise<void> {
    await this.pool.query('update poker_sessions set ended_at = to_timestamp($2 / 1000.0) where id = $1', [id, endedAt]);
  }

  async saveHand(hand: StoredHand): Promise<void> {
    const userIds = hand.players.map(p => p.userId).filter((u): u is string => !!u);
    await this.pool.query(
      `insert into poker_hands (id, session_id, room_key, hand_number, ended_at, data, user_ids)
       values ($1, $2, $3, $4, to_timestamp($5 / 1000.0), $6, $7) on conflict (id) do nothing`,
      [hand.id, hand.sessionId, hand.roomKey, hand.handNumber, hand.endedAt, JSON.stringify(hand), userIds],
    );
    await this.pool.query('update poker_sessions set hand_count = hand_count + 1 where id = $1', [hand.sessionId]);
  }

  async listSessions(roomKey: string, limit: number): Promise<SessionSummary[]> {
    const { rows } = await this.pool.query(
      `select * from poker_sessions where room_key = $1 order by started_at desc limit $2`,
      [roomKey, limit],
    );
    return rows.map(r => ({
      id: r.id, roomKey: r.room_key, roomName: r.room_name,
      startedAt: new Date(r.started_at).getTime(),
      endedAt: r.ended_at ? new Date(r.ended_at).getTime() : null,
      handCount: r.hand_count,
    }));
  }

  async listHands(sessionId: string, limit: number): Promise<StoredHand[]> {
    const { rows } = await this.pool.query(
      `select data from (select data, hand_number from poker_hands where session_id = $1
         order by hand_number desc limit $2) t order by hand_number asc`,
      [sessionId, limit],
    );
    return rows.map(r => (typeof r.data === 'string' ? JSON.parse(r.data) : r.data));
  }

  async createUser(u: UserRecord): Promise<boolean> {
    const res = await this.pool.query(
      `insert into poker_users (id, username, display_name, password_hash, avatar, photo, last_room, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8 / 1000.0)) on conflict (username) do nothing`,
      [u.id, u.username, u.displayName, u.passwordHash, u.avatar, u.photo, u.lastRoom ? JSON.stringify(u.lastRoom) : null, u.createdAt],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    const { rows } = await this.pool.query('select * from poker_users where id = $1', [id]);
    return rows[0] ? userFromRow(rows[0]) : null;
  }

  async getUserByUsername(username: string): Promise<UserRecord | null> {
    const { rows } = await this.pool.query('select * from poker_users where username = $1', [username]);
    return rows[0] ? userFromRow(rows[0]) : null;
  }

  async updateUser(id: string, patch: UserPatch): Promise<void> {
    const cols: Record<string, string> = { displayName: 'display_name', avatar: 'avatar', photo: 'photo', lastRoom: 'last_room' };
    const sets: string[] = [];
    const values: unknown[] = [id];
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in cols) || v === undefined) continue;
      values.push(k === 'lastRoom' ? (v ? JSON.stringify(v) : null) : v);
      sets.push(`${cols[k]} = $${values.length}`);
    }
    if (sets.length) await this.pool.query(`update poker_users set ${sets.join(', ')} where id = $1`, values);
  }

  async saveToken(tokenHash: string, userId: string, device: string): Promise<void> {
    await this.pool.query(
      'insert into poker_tokens (token_hash, user_id, device) values ($1, $2, $3) on conflict do nothing',
      [tokenHash, userId, device],
    );
  }

  async getToken(tokenHash: string): Promise<TokenRecord | null> {
    const { rows } = await this.pool.query('select * from poker_tokens where token_hash = $1', [tokenHash]);
    return rows[0] ? tokenFromRow(rows[0]) : null;
  }

  async touchToken(tokenHash: string): Promise<void> {
    await this.pool.query('update poker_tokens set last_used_at = now() where token_hash = $1', [tokenHash]);
  }

  async listTokens(userId: string): Promise<TokenRecord[]> {
    const { rows } = await this.pool.query('select * from poker_tokens where user_id = $1 order by last_used_at desc', [userId]);
    return rows.map(tokenFromRow);
  }

  async deleteUserTokens(userId: string, exceptHash?: string): Promise<void> {
    await this.pool.query('delete from poker_tokens where user_id = $1 and token_hash <> $2', [userId, exceptHash ?? '']);
  }

  async deleteToken(tokenHash: string): Promise<void> {
    await this.pool.query('delete from poker_tokens where token_hash = $1', [tokenHash]);
  }

  async saveStacks(roomKey: string, rows: { userId: string; chips: number }[]): Promise<void> {
    for (const r of rows) {
      await this.pool.query(
        `insert into poker_stacks (room_key, user_id, chips, updated_at) values ($1, $2, $3, now())
         on conflict (room_key, user_id) do update set chips = excluded.chips, updated_at = now()`,
        [roomKey, r.userId, r.chips],
      );
    }
  }

  async getStack(roomKey: string, userId: string): Promise<number | null> {
    const { rows } = await this.pool.query('select chips from poker_stacks where room_key = $1 and user_id = $2', [roomKey, userId]);
    return rows[0] ? Number(rows[0].chips) : null;
  }

  async clearStacks(roomKey: string): Promise<void> {
    await this.pool.query('delete from poker_stacks where room_key = $1', [roomKey]);
  }

  async touchUserRoom(userId: string, roomKey: string): Promise<void> {
    await this.pool.query(
      `insert into poker_user_rooms (user_id, room_key, last_at) values ($1, $2, now())
       on conflict (user_id, room_key) do update set last_at = now()`,
      [userId, roomKey],
    );
  }

  async listUserRooms(userId: string, limit: number): Promise<UserRoom[]> {
    const { rows } = await this.pool.query(
      `select u.room_key, r.name, u.last_at from poker_user_rooms u
       join poker_rooms r on r.slug = u.room_key
       where u.user_id = $1 order by u.last_at desc limit $2`,
      [userId, limit],
    );
    return rows.map(r => ({ roomKey: r.room_key, roomName: r.name, lastAt: new Date(r.last_at).getTime() }));
  }

  async hasUserRoom(userId: string, roomKey: string): Promise<boolean> {
    const { rows } = await this.pool.query('select 1 from poker_user_rooms where user_id = $1 and room_key = $2', [userId, roomKey]);
    return rows.length > 0;
  }

  async removeUserRoom(userId: string, roomKey: string): Promise<void> {
    await this.pool.query('delete from poker_user_rooms where user_id = $1 and room_key = $2', [userId, roomKey]);
  }

  async saveLiveState(roomKey: string, named: boolean, state: unknown): Promise<void> {
    await this.pool.query(
      `insert into poker_live (room_key, named, data, updated_at) values ($1, $2, $3, now())
       on conflict (room_key) do update set named = excluded.named, data = excluded.data, updated_at = now()`,
      [roomKey, named, JSON.stringify(state)],
    );
  }

  async loadLiveState(roomKey: string): Promise<unknown | null> {
    const { rows } = await this.pool.query('select data from poker_live where room_key = $1', [roomKey]);
    if (!rows[0]) return null;
    return typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data;
  }

  async deleteLiveState(roomKey: string): Promise<void> {
    await this.pool.query('delete from poker_live where room_key = $1', [roomKey]);
  }

  async pruneLiveStates(maxAgeMs: number): Promise<void> {
    await this.pool.query(
      `delete from poker_live where not named and updated_at < now() - ($1 || ' milliseconds')::interval`,
      [String(Math.floor(maxAgeMs))],
    );
  }

  async listUserHands(userId: string, limit: number): Promise<StoredHand[]> {
    const { rows } = await this.pool.query(
      'select data from poker_hands where $1 = any(user_ids) order by ended_at desc limit $2',
      [userId, limit],
    );
    return rows.map(r => (typeof r.data === 'string' ? JSON.parse(r.data) : r.data));
  }
}

export function wantsTls(url: string, env = process.env): boolean {
  if (env.PGSSL === 'disable') return false;
  if (env.PGSSL === 'require') return true;
  return /sslmode=(require|verify-ca|verify-full|prefer)/i.test(url) || /neon\.tech|supabase|render\.com|amazonaws/i.test(url);
}

function tokenFromRow(r: any): TokenRecord {
  return {
    tokenHash: r.token_hash, userId: r.user_id, device: r.device ?? 'Unknown device',
    createdAt: new Date(r.created_at).getTime(), lastUsedAt: new Date(r.last_used_at ?? r.created_at).getTime(),
  };
}

export function userFromRow(r: any): UserRecord {
  return {
    id: r.id, username: r.username, displayName: r.display_name, passwordHash: r.password_hash,
    avatar: r.avatar, photo: r.photo, createdAt: new Date(r.created_at).getTime(),
    lastRoom: typeof r.last_room === 'string' ? JSON.parse(r.last_room) : r.last_room ?? null,
  };
}

/** Postgres when DATABASE_URL is set, otherwise JSON files in DATA_DIR (default ./data). */
export async function createStore(env = process.env): Promise<Store> {
  const store: Store = env.DATABASE_URL
    ? new PostgresStore(env.DATABASE_URL)
    : new FileStore(env.DATA_DIR ?? join(process.cwd(), 'data'));
  await store.init();
  return store;
}
