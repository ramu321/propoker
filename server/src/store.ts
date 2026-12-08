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
}

// ------------------------------------------------------------------ memory

/** Keeps everything in memory. Base for FileStore; also used by tests. */
export class MemoryStore implements Store {
  readonly kind: Store['kind'] = 'memory';
  protected rooms = new Map<string, RoomRecord>();
  protected sessions = new Map<string, SessionSummary>();
  protected hands = new Map<string, StoredHand[]>();

  async init(): Promise<void> {}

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
      // Neon and most hosted Postgres require TLS.
      ssl: /localhost|127\.0\.0\.1/.test(this.url) ? undefined : { rejectUnauthorized: false },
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
    await this.pool.query(
      `insert into poker_hands (id, session_id, room_key, hand_number, ended_at, data)
       values ($1, $2, $3, $4, to_timestamp($5 / 1000.0), $6) on conflict (id) do nothing`,
      [hand.id, hand.sessionId, hand.roomKey, hand.handNumber, hand.endedAt, JSON.stringify(hand)],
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
}

/** Postgres when DATABASE_URL is set, otherwise JSON files in DATA_DIR (default ./data). */
export async function createStore(env = process.env): Promise<Store> {
  const store: Store = env.DATABASE_URL
    ? new PostgresStore(env.DATABASE_URL)
    : new FileStore(env.DATA_DIR ?? join(process.cwd(), 'data'));
  await store.init();
  return store;
}
