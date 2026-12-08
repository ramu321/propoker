import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Account, ProfileUpdate } from '../../src/app/poker/protocol';
import { sanitizeAvatar, sanitizeName, sanitizePhoto } from './room';
import { Store, UserRecord } from './store';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const USERNAME_RULE = 'Username: 3–20 letters, numbers, . _ or -';
export const PASSWORD_RULE = 'Password must be at least 6 characters';
const MAX_LOGIN_FAILURES = 8;
/** A device stays signed in while it's used at least once every 30 days. */
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60_000;
const TOUCH_EVERY_MS = 60 * 60_000;
const LOGIN_LOCKOUT_MS = 2 * 60_000;

export type AuthResult = { ok: true; account: Account; token: string; user: UserRecord } | { ok: false; error: string };

/** Friendly device name from a browser user-agent, e.g. "iPhone · Safari". */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${os} · ${browser}`;
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function usernameKey(name: string): string | null {
  const n = String(name ?? '').trim();
  return /^[A-Za-z0-9._-]{3,20}$/.test(n) ? n.toLowerCase() : null;
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [algo, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}


/** Player accounts: sign up, log in, stay logged in (token), profile. */
export class AuthService {
  private failures = new Map<string, { count: number; until: number }>();

  constructor(private store: Store) {}

  async register(req: { username: string; password: string; displayName?: string; avatar?: string; photo?: string | null }, device = 'Device'): Promise<AuthResult> {
    const username = usernameKey(req?.username);
    if (!username) return { ok: false, error: USERNAME_RULE };
    if (typeof req.password !== 'string' || req.password.length < 6 || req.password.length > 200) {
      return { ok: false, error: PASSWORD_RULE };
    }
    const user: UserRecord = {
      id: randomUUID(),
      username,
      displayName: sanitizeName(req.displayName || req.username),
      passwordHash: await hashPassword(req.password),
      avatar: sanitizeAvatar(req.avatar ?? ''),
      photo: sanitizePhoto(req.photo),
      createdAt: Date.now(),
      lastRoom: null,
    };
    if (!(await this.store.createUser(user))) return { ok: false, error: 'That username is taken — try another or log in' };
    return this.issue(user, device);
  }

  async login(req: { username: string; password: string }, clientKey: string, device = 'Device'): Promise<AuthResult> {
    const username = usernameKey(req?.username);
    const lockKey = `${clientKey}|${username ?? ''}`;
    const fail = this.failures.get(lockKey);
    if (fail?.until && fail.until > Date.now()) {
      return { ok: false, error: `Too many attempts — try again in ${Math.ceil((fail.until - Date.now()) / 1000)}s` };
    }
    const user = username ? await this.store.getUserByUsername(username) : null;
    const ok = !!user && typeof req.password === 'string' && (await checkPassword(req.password, user.passwordHash));
    if (!ok) {
      const lockExpired = !!fail?.until && fail.until <= Date.now();
      const count = (fail && !lockExpired ? fail.count : 0) + 1;
      this.failures.set(lockKey, { count, until: count >= MAX_LOGIN_FAILURES ? Date.now() + LOGIN_LOCKOUT_MS : 0 });
      return { ok: false, error: 'Wrong username or password' };
    }
    this.failures.delete(lockKey);
    return this.issue(user!, device);
  }

  /** Stay logged in: exchange a saved token for the account. */
  async resume(token: string): Promise<UserRecord | null> {
    if (typeof token !== 'string' || token.length < 20) return null;
    const hash = hashToken(token);
    const t = await this.store.getToken(hash);
    if (!t) return null;
    if (Date.now() - t.lastUsedAt > SESSION_IDLE_MS) {
      await this.store.deleteToken(hash); // unused for 30 days: signed out
      return null;
    }
    if (Date.now() - t.lastUsedAt > TOUCH_EVERY_MS) await this.store.touchToken(hash);
    return this.store.getUserById(t.userId);
  }

  /** Signed-in devices for the account; `current` marks this one. */
  async devices(userId: string, currentToken: string | null): Promise<{ id: string; device: string; createdAt: number; lastUsedAt: number; current: boolean }[]> {
    const current = currentToken ? hashToken(currentToken) : '';
    return (await this.store.listTokens(userId)).map(t => ({
      id: t.tokenHash.slice(0, 12), device: t.device, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, current: t.tokenHash === current,
    }));
  }

  /** Sign out all other devices (keep this one). */
  async logoutOthers(userId: string, currentToken: string | null): Promise<void> {
    await this.store.deleteUserTokens(userId, currentToken ? hashToken(currentToken) : undefined);
  }

  async logout(token: string | null): Promise<void> {
    if (token) await this.store.deleteToken(hashToken(token));
  }

  async updateProfile(userId: string, p: ProfileUpdate): Promise<UserRecord | null> {
    const patch: Partial<UserRecord> = {};
    if (p.name) patch.displayName = sanitizeName(p.name);
    if (p.avatar) patch.avatar = sanitizeAvatar(p.avatar);
    if (p.photo !== undefined) patch.photo = sanitizePhoto(p.photo);
    await this.store.updateUser(userId, patch);
    return this.store.getUserById(userId);
  }

  toAccount(user: UserRecord, lastRoomExists = true): Account {
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      avatar: user.avatar,
      photo: user.photo,
      lastRoom: user.lastRoom && lastRoomExists ? { roomId: user.lastRoom.name, named: user.lastRoom.named } : null,
    };
  }

  private async issue(user: UserRecord, device: string): Promise<AuthResult> {
    const token = randomBytes(32).toString('base64url');
    await this.store.saveToken(hashToken(token), user.id, device);
    return { ok: true, account: this.toAccount(user), token, user };
  }
}
