import { Injectable, computed, inject, signal } from '@angular/core';
import { MediaService } from './media.service';
import { ProfileService } from './profile.service';
import { AccountService } from './account.service';
import { SoundService } from './sound.service';
import { PlayerAction } from './models';
import { HistoryResponse, JoinResponse, ProfileUpdate, RoomSettings, TableView } from './protocol';
import { SocketService } from './socket.service';

interface Saved {
  token: string;
  name: string;
  avatar: string;
}

/**
 * Client-side game state. The server is authoritative; this just sends intentions
 * and stores the latest view of the table.
 */
@Injectable({ providedIn: 'root' })
export class GameService {
  private sockets = inject(SocketService);
  private media = inject(MediaService);
  private sound = inject(SoundService);
  private profiles = inject(ProfileService);
  private account = inject(AccountService);
  private socket = this.sockets.socket;
  private roomId: string | null = null;
  private named = false;

  readonly state = signal<TableView | null>(null);
  /** Local time the latest view arrived (for the turn countdown). */
  readonly receivedAt = signal(0);
  readonly error = signal<string | null>(null);
  /** Profile photos by player id. */
  readonly photos = signal<Record<string, string>>({});
  readonly connected = this.sockets.connected;

  readonly me = computed(() => {
    const s = this.state();
    return s?.players.find(p => p.id === s.youId) ?? null;
  });
  readonly isHost = computed(() => !!this.state() && this.state()!.hostId === this.state()!.youId);
  readonly isMyTurn = computed(() => !!this.state() && this.state()!.currentPlayerId === this.state()!.youId);
  readonly legal = computed(() => this.state()?.legal ?? null);

  constructor() {
    this.socket.on('room:state', view => {
      this.state.set(view);
      this.receivedAt.set(Date.now());
      // Everyone connected in the room (seated or watching) should be on the voice call.
      this.media.sync(view.youId, [
        ...view.players.filter(p => p.connected).map(p => p.id),
        ...view.spectators.filter(w => w.connected).map(w => w.id),
      ]);
      this.sound.onView(view);
      this.profiles.onView(view);
    });
    this.socket.on('room:photos', photos => this.photos.set(photos ?? {}));
    this.socket.on('room:closed', reason => {
      this.leave();
      this.flash(reason || 'This room was closed');
    });
    this.socket.on('room:error', msg => this.flash(msg));
    // On every (re)connect: restore the login first, then silently re-join the table.
    this.socket.on('connect', async () => {
      await this.account.resume();
      if (this.roomId && this.state()) void this.join(this.roomId, '', '', true);
    });
  }

  async createRoom(
    name: string, avatar: string, settings: RoomSettings, permanent?: { roomName: string; pin: string },
  ): Promise<boolean> {
    const photo = this.profiles.profile().photo;
    const res = await this.socket
      .timeout(10000)
      .emitWithAck('room:create', { name, avatar, settings, photo, roomName: permanent?.roomName, pin: permanent?.pin })
      .catch(() => null);
    if (res?.ok && permanent) this.rememberPin(res.roomId, permanent.pin);
    return this.handleJoin(res, name, avatar);
  }

  /** Join by room code (K7QX2M) or permanent room name (AllInAmigos, needs the PIN). */
  /** New arrivals come in watching and pick a chair; a reconnect gets its old seat back. */
  async join(roomId: string, name: string, avatar: string, silent = false, pin?: string, watch = true): Promise<boolean> {
    const id = roomId.trim().replace(/^\/+/, '');
    const saved = this.load(id);
    const usePin = pin || this.recallPin(id) || undefined;
    const res = await this.socket
      .timeout(10000)
      .emitWithAck('room:join', {
        roomId: id,
        name: name || saved?.name || 'Player',
        avatar: avatar || saved?.avatar || '🙂',
        token: saved?.token,
        photo: this.profiles.profile().photo,
        pin: usePin,
        watch,
      })
      .catch(() => null);
    if (silent && !res?.ok) {
      this.leave();
      this.flash(res && !res.ok ? res.error : 'Lost connection to the table');
      return false;
    }
    if (res?.ok && usePin) this.rememberPin(res.roomId, usePin);
    return this.handleJoin(res, name || saved?.name || '', avatar || saved?.avatar || '');
  }

  /** True when the last join attempt failed because a PIN is needed (or was wrong). */
  readonly needsPin = signal(false);

  private handleJoin(res: JoinResponse | null, name: string, avatar: string): boolean {
    this.needsPin.set(false);
    if (!res) {
      this.flash('Server not reachable');
      return false;
    }
    if (!res.ok) {
      this.needsPin.set(!!res.needsPin);
      this.flash(res.error);
      return false;
    }
    this.roomId = res.roomId;
    this.named = res.named;
    this.save(res.roomId, { token: res.token, name, avatar });
    history.replaceState(null, '', res.named ? `/${encodeURIComponent(res.roomId)}` : `/?room=${res.roomId}`);
    this.media.connectTo(res.peers, res.playerId);
    return true;
  }

  /** Permanent rooms: set a new PIN (you're already in the room). */
  async changePin(pin: string): Promise<string | null> {
    const res = await this.socket.timeout(10000).emitWithAck('room:change-pin', pin).catch(() => null);
    if (!res) return 'Server not reachable';
    if (res.ok && this.roomId) this.rememberPin(this.roomId, pin);
    return res.ok ? null : res.error ?? 'Could not change the PIN';
  }

  /** Permanent rooms: delete the room for everyone (and its saved history). */
  async deleteRoom(): Promise<string | null> {
    const res = await this.socket.timeout(10000).emitWithAck('room:delete').catch(() => null);
    if (!res) return 'Server not reachable';
    if (res.ok) {
      this.leave();
      this.flash('Room deleted');
    }
    return res.ok ? null : res.error ?? 'Could not delete the room';
  }

  /** Site owner: delete any permanent room with the server's ADMIN_KEY (forgotten PIN). */
  async ownerDeleteRoom(name: string, adminKey: string): Promise<string | null> {
    const res = await this.socket.timeout(10000).emitWithAck('owner:delete-room', { name, adminKey }).catch(() => null);
    if (!res) return 'Server not reachable';
    return res.ok ? null : res.error ?? 'Could not delete the room';
  }

  /** Saved hands for this table (default: the current session). */
  async history(sessionId?: string): Promise<HistoryResponse | null> {
    const res = await this.socket.timeout(10000).emitWithAck('history:get', { sessionId }).catch(() => null);
    if (!res || 'error' in res) {
      this.flash(res?.error ?? 'Could not load hand history');
      return null;
    }
    return res;
  }

  leave(): void {
    this.socket.emit('room:leave');
    this.account.clearLastRoom();
    this.media.stop();
    this.roomId = null;
    this.state.set(null);
    this.photos.set({});
    history.replaceState(null, '', '/');
  }

  start(): void { this.socket.emit('game:start'); }
  /** Any player can change the table theme ("auto" or a theme id). */
  setTheme(theme: string): void { this.socket.emit('admin:theme', theme); }
  sitDown(chair?: number): void { this.socket.emit('seat:sit', chair); }
  standUp(): void { this.socket.emit('seat:stand'); }
  setTiming(t: { handDelaySeconds?: number; turnSeconds?: number }): void { this.socket.emit('admin:timing', t); }
  /** Any player can pause / resume. */
  pause(paused: boolean): void { this.socket.emit('admin:pause', paused); }
  updateProfile(p: ProfileUpdate): void { if (this.state()) this.socket.emit('profile:update', p); }
  act(action: PlayerAction): void { if (this.isMyTurn()) this.socket.emit('game:act', action); }
  rebuy(): void { this.socket.emit('game:rebuy'); }
  /** After the hand ends: show your hole cards to the table. */
  showCards(): void { this.socket.emit('game:show'); }
  /** New stacks for everyone (and optionally blinds), back to the lobby. */
  resetTable(changes: Partial<RoomSettings>): void { this.socket.emit('admin:reset', changes); }
  chat(text: string): void { if (text.trim()) this.socket.emit('chat:send', text); }

  inviteLink(): string {
    const s = this.state();
    if (!s) return location.origin;
    return s.named ? `${location.origin}/${encodeURIComponent(s.roomId)}` : `${location.origin}/?room=${s.roomId}`;
  }

  flash(msg: string): void {
    this.error.set(msg);
    setTimeout(() => this.error() === msg && this.error.set(null), 4000);
  }

  private save(roomId: string, data: Saved): void {
    try { localStorage.setItem(`poker:room:${roomId.toLowerCase()}`, JSON.stringify(data)); } catch { /* private mode */ }
  }

  private load(roomId: string): Saved | null {
    try { return JSON.parse(localStorage.getItem(`poker:room:${roomId.toLowerCase()}`) ?? 'null'); } catch { return null; }
  }

  /** PIN is kept for this browser tab only, so a reconnect after a server restart is seamless. */
  private rememberPin(roomId: string, pin: string): void {
    try { sessionStorage.setItem(`poker:pin:${roomId.toLowerCase()}`, pin); } catch { /* ignore */ }
  }

  private recallPin(roomId: string): string | null {
    try { return sessionStorage.getItem(`poker:pin:${roomId.toLowerCase()}`); } catch { return null; }
  }
}
