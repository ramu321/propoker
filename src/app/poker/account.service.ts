import { Injectable, inject, signal } from '@angular/core';
import { ProfileService } from './profile.service';
import { Account, AuthResponse, DeviceInfo, MyRoom, ProfileUpdate, StoredHand } from './protocol';
import { SocketService } from './socket.service';

const TOKEN_KEY = 'poker:authToken';

/**
 * Player accounts. Signing in makes you the same player on every device: your seat and chips
 * follow you, and you're taken back to your last table when you log in again.
 */
@Injectable({ providedIn: 'root' })
export class AccountService {
  private socket = inject(SocketService).socket;
  private profiles = inject(ProfileService);

  /** The signed-in account, or null for guests. */
  readonly account = signal<Account | null>(null);
  /** True until the saved login (if any) has been checked on startup. */
  readonly restoring = signal(!!this.loadToken());
  /** The automatic "back to your last table" happens once per page load, not every time the lobby shows. */
  autoReturnDone = false;

  /** Permanent rooms you've joined, with who's there right now. */
  async myRooms(): Promise<MyRoom[] | null> {
    const res = await this.socket.timeout(10000).emitWithAck('auth:my-rooms').catch(() => null);
    return res && 'rooms' in res ? res.rooms : null;
  }

  async forgetRoom(roomId: string): Promise<void> {
    await this.socket.timeout(10000).emitWithAck('auth:forget-room', roomId).catch(() => null);
  }

  /** Left a table on purpose: don't take them back there automatically. */
  clearLastRoom(): void {
    const a = this.account();
    if (a?.lastRoom) this.account.set({ ...a, lastRoom: null });
  }

  async register(username: string, password: string, displayName: string): Promise<string | null> {
    const p = this.profiles.profile();
    const res = await this.socket
      .timeout(10000)
      .emitWithAck('auth:register', { username, password, displayName, avatar: p.avatar, photo: p.photo })
      .catch(() => null);
    return this.accept(res);
  }

  async login(username: string, password: string): Promise<string | null> {
    const res = await this.socket.timeout(10000).emitWithAck('auth:login', { username, password }).catch(() => null);
    return this.accept(res);
  }

  /** Re-attach this connection to the saved login (on startup and after every reconnect). */
  async resume(): Promise<Account | null> {
    const token = this.loadToken();
    if (!token) {
      this.restoring.set(false);
      return null;
    }
    const res = await this.socket.timeout(10000).emitWithAck('auth:resume', token).catch(() => null);
    this.restoring.set(false);
    if (res?.ok) {
      this.setAccount(res.account);
      return res.account;
    }
    if (res && !res.ok) this.clear(); // token no longer valid
    return null;
  }

  logout(): void {
    this.autoReturnDone = true;
    this.socket.emit('auth:logout');
    this.clear();
  }

  async updateProfile(p: ProfileUpdate): Promise<string | null> {
    const res = await this.socket.timeout(10000).emitWithAck('auth:profile', p).catch(() => null);
    if (!res) return 'Server not reachable';
    if (!res.ok) return res.error;
    this.setAccount(res.account);
    return null;
  }

  /** Devices signed in to this account. */
  async devices(): Promise<DeviceInfo[] | null> {
    const res = await this.socket.timeout(10000).emitWithAck('auth:devices').catch(() => null);
    return res && 'devices' in res ? res.devices : null;
  }

  /** Sign out every other device; this one stays signed in. */
  async logoutOthers(): Promise<boolean> {
    const res = await this.socket.timeout(10000).emitWithAck('auth:logout-others').catch(() => null);
    return !!res?.ok;
  }

  /** Your hands across every room and device. */
  async myHands(): Promise<{ hands: StoredHand[]; youId: string } | null> {
    const res = await this.socket.timeout(10000).emitWithAck('auth:my-hands').catch(() => null);
    return res && !('error' in res) ? res : null;
  }

  private accept(res: AuthResponse | null): string | null {
    if (!res) return 'Server not reachable';
    if (!res.ok) return res.error;
    try { localStorage.setItem(TOKEN_KEY, res.token); } catch { /* private mode */ }
    this.setAccount(res.account);
    return null;
  }

  private setAccount(a: Account): void {
    this.account.set(a);
    // Keep the local profile in sync so the lobby and profile dialog show account details.
    this.profiles.save({ name: a.displayName, avatar: a.avatar || this.profiles.profile().avatar, photo: a.photo });
  }

  private clear(): void {
    this.account.set(null);
    try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  }

  private loadToken(): string | null {
    try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
  }
}
