import { Injectable, computed, inject, signal } from '@angular/core';
import { MediaService } from './media.service';
import { PlayerAction } from './models';
import { JoinResponse, RoomSettings, TableView } from './protocol';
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
  private socket = this.sockets.socket;
  private roomId: string | null = null;

  readonly state = signal<TableView | null>(null);
  /** Local time the latest view arrived (for the turn countdown). */
  readonly receivedAt = signal(0);
  readonly error = signal<string | null>(null);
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
    });
    this.socket.on('room:error', msg => this.flash(msg));
    // After a network blip, silently re-join with our token and re-establish calls.
    this.socket.on('connect', () => {
      if (this.roomId && this.state()) void this.join(this.roomId, '', '', true);
    });
  }

  async createRoom(name: string, avatar: string, settings: RoomSettings): Promise<boolean> {
    const res = await this.socket.timeout(8000).emitWithAck('room:create', { name, avatar, settings }).catch(() => null);
    return this.handleJoin(res, name, avatar);
  }

  async join(roomId: string, name: string, avatar: string, silent = false): Promise<boolean> {
    const code = roomId.trim().toUpperCase();
    const saved = this.load(code);
    const res = await this.socket
      .timeout(8000)
      .emitWithAck('room:join', {
        roomId: code,
        name: name || saved?.name || 'Player',
        avatar: avatar || saved?.avatar || '🙂',
        token: saved?.token,
      })
      .catch(() => null);
    if (silent && !res?.ok) {
      this.leave();
      this.flash(res && !res.ok ? res.error : 'Lost connection to the table');
      return false;
    }
    return this.handleJoin(res, name || saved?.name || '', avatar || saved?.avatar || '');
  }

  private handleJoin(res: JoinResponse | null, name: string, avatar: string): boolean {
    if (!res) {
      this.flash('Server not reachable');
      return false;
    }
    if (!res.ok) {
      this.flash(res.error);
      return false;
    }
    this.roomId = res.roomId;
    this.save(res.roomId, { token: res.token, name, avatar });
    history.replaceState(null, '', `?room=${res.roomId}`);
    this.media.connectTo(res.peers);
    return true;
  }

  leave(): void {
    this.socket.emit('room:leave');
    this.media.stop();
    this.roomId = null;
    this.state.set(null);
    history.replaceState(null, '', location.pathname);
  }

  start(): void { this.socket.emit('game:start'); }
  act(action: PlayerAction): void { if (this.isMyTurn()) this.socket.emit('game:act', action); }
  rebuy(): void { this.socket.emit('game:rebuy'); }
  /** Host only: new stacks (and optionally blinds), back to the lobby. */
  resetTable(changes: Partial<RoomSettings>): void { this.socket.emit('admin:reset', changes); }
  chat(text: string): void { if (text.trim()) this.socket.emit('chat:send', text); }

  inviteLink(): string {
    return `${location.origin}${location.pathname}?room=${this.state()?.roomId ?? ''}`;
  }

  private flash(msg: string): void {
    this.error.set(msg);
    setTimeout(() => this.error() === msg && this.error.set(null), 4000);
  }

  private save(roomId: string, data: Saved): void {
    try { localStorage.setItem(`poker:${roomId}`, JSON.stringify(data)); } catch { /* private mode */ }
  }

  private load(roomId: string): Saved | null {
    try { return JSON.parse(localStorage.getItem(`poker:${roomId}`) ?? 'null'); } catch { return null; }
  }
}
