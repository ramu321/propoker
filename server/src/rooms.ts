import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { RoomSettings } from '../../src/app/poker/protocol';
import { Room, RoomSnapshot, RoomTiming, Transport, newRoomCode, validateSettings } from './room';
import { Store } from './store';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/** Paths the app already uses, so they can't become room names. */
const RESERVED = new Set([
  'api', 'assets', 'health', 'ice-servers', 'index', 'index.html', 'sounds', 'socket.io', 'favicon.ico',
  'media', 'admin', 'login', 'logout', 'static', 'public', 'robots.txt',
]);

export const PIN_RULE = 'PIN must be 4–8 digits';
export const NAME_RULE = 'Room name must be 3–24 letters, numbers, - or _';

const MAX_PIN_FAILURES = 5;
const LOCKOUT_MS = 60_000;

/** Returns the lower-case key for a valid room name, or null. */
export function roomNameKey(name: string): string | null {
  const n = (name ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/.test(n)) return null;
  const key = n.toLowerCase();
  return RESERVED.has(key) ? null : key;
}

export function validPin(pin: string | undefined): pin is string {
  return typeof pin === 'string' && /^\d{4,8}$/.test(pin);
}

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pin, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [algo, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(pin, Buffer.from(salt, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}

export type OpenResult =
  | { ok: true; room: Room }
  | { ok: false; error: string; needsPin?: boolean };

/**
 * Keeps live rooms in memory and brings permanent rooms back from storage on demand
 * (e.g. after the free server wakes up from sleep).
 */
export class RoomManager {
  readonly rooms = new Map<string, Room>();
  private pinHashes = new Map<string, string>();
  private failures = new Map<string, { count: number; until: number }>();
  private reviving = new Map<string, Promise<Room | null>>();

  constructor(
    private store: Store,
    private transport: Transport,
    private timing?: RoomTiming,
    /** Site owner secret (ADMIN_KEY env var). Empty = owner tools disabled. */
    private adminKey: string = '',
  ) {}

  /** New PIN for a permanent room (by someone already in it). */
  async changePin(room: Room, pin: string): Promise<OpenResult> {
    if (!room.named) return { ok: false, error: 'Only permanent rooms have a PIN' };
    if (!validPin(pin)) return { ok: false, error: PIN_RULE };
    const hash = await hashPin(pin);
    await this.store.updateRoomPin(room.key, hash);
    this.pinHashes.set(room.key, hash);
    return { ok: true, room };
  }

  /** Delete a permanent room everywhere: close it for anyone inside, remove it and its history. */
  async deleteNamed(key: string, reason: string): Promise<boolean> {
    const live = this.rooms.get(key);
    if (live) {
      live.close(reason);
      this.rooms.delete(key);
    }
    this.pinHashes.delete(key);
    const existed = await this.store.deleteRoom(key);
    return existed || !!live;
  }

  /**
   * Site owner: delete any permanent room using ADMIN_KEY (for forgotten PINs).
   * Wrong keys count toward the same lockout as wrong PINs.
   */
  async ownerDelete(name: string, key: string, clientKey: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.adminKey) return { ok: false, error: 'Owner tools are off — set ADMIN_KEY on the server to enable them' };
    const lockKey = `${clientKey}|owner`;
    const fail = this.failures.get(lockKey);
    if (fail?.until && fail.until > Date.now()) {
      return { ok: false, error: `Too many wrong keys — try again in ${Math.ceil((fail.until - Date.now()) / 1000)}s` };
    }
    const a = Buffer.from(String(key ?? ''));
    const b = Buffer.from(this.adminKey);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      const lockExpired = !!fail?.until && fail.until <= Date.now();
      const count = (fail && !lockExpired ? fail.count : 0) + 1;
      this.failures.set(lockKey, { count, until: count >= MAX_PIN_FAILURES ? Date.now() + LOCKOUT_MS : 0 });
      return { ok: false, error: 'Wrong admin key' };
    }
    this.failures.delete(lockKey);
    const slug = roomNameKey(name);
    if (!slug) return { ok: false, error: NAME_RULE };
    const deleted = await this.deleteNamed(slug, 'This room was deleted by the site owner');
    return deleted ? { ok: true } : { ok: false, error: `No permanent room called "${name.trim()}"` };
  }

  /** Quick table with a random code (no PIN). */
  createQuick(settings: Partial<RoomSettings> | undefined): Room {
    const id = newRoomCode(new Set([...this.rooms.keys()].map(k => k.toUpperCase())));
    const room = new Room(id, validateSettings(settings), this.transport, this.timing, { store: this.store });
    this.rooms.set(room.key, room);
    return room;
  }

  /** Permanent room like /AllInAmigos, protected by a PIN. */
  async createNamed(name: string, pin: string | undefined, settings: Partial<RoomSettings> | undefined): Promise<OpenResult> {
    const key = roomNameKey(name);
    if (!key) return { ok: false, error: NAME_RULE };
    if (!validPin(pin)) return { ok: false, error: PIN_RULE };
    if (this.rooms.has(key) || (await this.store.getRoom(key))) {
      return { ok: false, error: `"${name.trim()}" is already taken — pick another name or join it with its PIN` };
    }
    const clean = validateSettings(settings);
    const pinHash = await hashPin(pin);
    const created = await this.store.createRoom({ slug: key, name: name.trim(), pinHash, settings: clean, createdAt: Date.now() });
    if (!created) return { ok: false, error: `"${name.trim()}" is already taken` };
    const room = this.instantiate(name.trim(), key, clean, pinHash);
    return { ok: true, room };
  }

  /**
   * Find a room by code or name for joining. Permanent rooms need the PIN, unless the
   * player presents a valid reconnect token (they already entered the PIN earlier).
   */
  async open(roomId: string, opts: { pin?: string; token?: string; clientKey: string; userId?: string }): Promise<OpenResult> {
    const key = String(roomId ?? '').trim().toLowerCase();
    if (!key) return { ok: false, error: 'Enter a room code or name' };
    const room = this.rooms.get(key) ?? (await this.revive(key));
    if (!room) return { ok: false, error: 'Room not found — check the code or name, or create a new table' };
    if (!room.named) return { ok: true, room };

    if (opts.token && [...room.members.values()].some(m => m.token === opts.token)) return { ok: true, room };
    // Signed-in players who have sat at this table before don't need the PIN again.
    if (opts.userId && ((await this.store.hasUserRoom(opts.userId, room.key)) || (await this.store.getStack(room.key, opts.userId)) !== null)) {
      return { ok: true, room };
    }

    const lockKey = `${opts.clientKey}|${key}`;
    const fail = this.failures.get(lockKey);
    if (fail && fail.until > Date.now()) {
      return { ok: false, error: `Too many wrong PINs — try again in ${Math.ceil((fail.until - Date.now()) / 1000)}s`, needsPin: true };
    }
    if (!opts.pin) return { ok: false, error: `Enter the PIN for ${room.id}`, needsPin: true };

    const hash = this.pinHashes.get(key);
    if (hash && validPin(opts.pin) && (await verifyPin(opts.pin, hash))) {
      this.failures.delete(lockKey);
      return { ok: true, room };
    }
    const lockExpired = !!fail?.until && fail.until <= Date.now();
    const count = (fail && !lockExpired ? fail.count : 0) + 1;
    this.failures.set(lockKey, { count, until: count >= MAX_PIN_FAILURES ? Date.now() + LOCKOUT_MS : 0 });
    return { ok: false, error: 'Wrong PIN', needsPin: true };
  }

  /** Who's at a room right now (rooms not loaded in memory are empty). */
  liveInfo(key: string): { online: string[]; playing: boolean; paused: boolean } {
    const r = this.rooms.get(key);
    if (!r) return { online: [], playing: false, paused: false };
    return { online: r.connectedMembers().map(m => m.name), playing: r.phase === 'playing', paused: r.paused };
  }

  /** Does a room still exist (live, or a permanent room in storage)? */
  async exists(key: string): Promise<boolean> {
    if (this.rooms.has(key)) return true;
    if (!roomNameKey(key)) return false;
    return !!(await this.store.getRoom(key)) || !!(await this.store.loadLiveState(key));
  }

  /** Drop idle rooms from memory. Permanent rooms come back from storage when someone visits. */
  cleanup(idleMs: number): void {
    for (const [key, r] of this.rooms) {
      if (r.isEmpty && Date.now() - r.lastActivity > idleMs) {
        r.dispose();
        this.rooms.delete(key);
      }
    }
    for (const [k, f] of this.failures) if (f.until && f.until < Date.now()) this.failures.delete(k);
  }

  private async revive(key: string): Promise<Room | null> {
    if (!roomNameKey(key)) return null;
    let pending = this.reviving.get(key);
    if (!pending) {
      pending = (async () => {
        const live = this.rooms.get(key);
        if (live) return live;
        const rec = await this.store.getRoom(key);
        const state = (await this.store.loadLiveState(key)) as RoomSnapshot | null;
        // A saved game in progress: bring the table back exactly where it was.
        if (state?.v === 1 && (!state.named || rec)) {
          const room = Room.restore(state, this.transport, this.timing, this.store);
          this.rooms.set(key, room);
          if (rec) this.pinHashes.set(key, rec.pinHash);
          return room;
        }
        if (!rec) return null;
        return this.instantiate(rec.name, key, validateSettings(rec.settings), rec.pinHash);
      })().finally(() => this.reviving.delete(key));
      this.reviving.set(key, pending);
    }
    return pending;
  }

  private instantiate(name: string, key: string, settings: RoomSettings, pinHash: string): Room {
    const room = new Room(name, settings, this.transport, this.timing, { key, named: true, store: this.store });
    this.rooms.set(key, room);
    this.pinHashes.set(key, pinHash);
    return room;
  }
}
