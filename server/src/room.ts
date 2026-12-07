import { randomBytes, randomUUID } from 'node:crypto';
import { PlayerAction } from '../../src/app/poker/models';
import { PokerEngine } from '../../src/app/poker/poker-engine';
import { ChatMessage, MediaState, ProfileUpdate, PublicPlayer, RoomSettings, TableView } from '../../src/app/poker/protocol';

export const MAX_PLAYERS = 10;
/** Profile photos are sent as small data URLs (the client resizes to ~96px). */
const MAX_PHOTO_CHARS = 60_000;

export interface RoomTiming {
  nextHandDelayMs: number;
  disconnectGraceMs: number;
  disconnectedTurnMs: number;
}
const DEFAULT_TIMING: RoomTiming = { nextHandDelayMs: 5000, disconnectGraceMs: 2 * 60_000, disconnectedTurnMs: 5000 };

/** How the room talks to the outside world (Socket.IO in production, a fake in tests). */
export interface Transport {
  sendState(socketId: string, view: TableView): void;
  /** Profile photos travel separately from the (frequent) table state to keep updates small. */
  sendPhotos(socketId: string, photos: Record<string, string>): void;
  peerLeft(roomId: string, peerId: string): void;
}

interface Member {
  id: string;
  token: string;
  name: string;
  avatar: string;
  photo: string | null;
  socketId: string | null;
  media: MediaState;
  dropTimer?: ReturnType<typeof setTimeout>;
}

/**
 * One poker table. The server's engine is the single source of truth:
 * clients only send intentions (act/start/pause/reset…) and receive views.
 * Every seated player can use the admin controls (start, pause, reset).
 */
export class Room {
  readonly engine: PokerEngine;
  readonly members = new Map<string, Member>();
  /** Creator of the table (shown with a ★). Admin controls are open to everyone. */
  hostId = '';
  phase: 'lobby' | 'playing' = 'lobby';
  paused = false;
  pausedBy: string | null = null;
  chat: ChatMessage[] = [];
  lastActivity = Date.now();

  private chatId = 0;
  private turnTimer?: ReturnType<typeof setTimeout>;
  private turnDeadline: number | null = null;
  /** Time left on the clock while paused. */
  private frozenTurnMs: number | null = null;
  private turnFor: string | null = null;
  private nextHandTimer?: ReturnType<typeof setTimeout>;

  constructor(
    readonly id: string,
    public settings: RoomSettings,
    private transport: Transport,
    private timing: RoomTiming = DEFAULT_TIMING,
  ) {
    this.engine = new PokerEngine({
      smallBlind: settings.smallBlind,
      bigBlind: settings.bigBlind,
      startingChips: settings.startingChips,
    });
  }

  // ------------------------------------------------------------ membership

  /** Join or re-join. Returns null when the table is full. */
  join(socketId: string, name: string, avatar: string, token?: string, photo?: string | null): Member | null {
    this.lastActivity = Date.now();
    const existing = token ? [...this.members.values()].find(m => m.token === token) : undefined;

    if (existing) {
      clearTimeout(existing.dropTimer);
      existing.socketId = socketId;
      if (name) this.rename(existing, name);
      if (photo !== undefined) existing.photo = sanitizePhoto(photo);
      this.addLog(`${existing.name} reconnected`);
      this.broadcastPhotos();
      this.broadcast();
      return existing;
    }
    if (this.members.size >= MAX_PLAYERS) return null;

    const member: Member = {
      id: randomUUID(),
      token: randomBytes(16).toString('hex'),
      name: sanitizeName(name),
      avatar: sanitizeAvatar(avatar),
      photo: sanitizePhoto(photo),
      socketId,
      media: { mic: false, cam: false },
    };
    this.members.set(member.id, member);
    if (!this.hostId) this.hostId = member.id;
    this.engine.addPlayer({ id: member.id, name: member.name, avatar: member.avatar });
    this.addLog(`${member.name} joined the table`);
    this.broadcastPhotos();
    this.broadcast();
    this.maybeStartNextHand();
    return member;
  }

  /** Socket dropped: keep the seat for a grace period so the player can reconnect. */
  disconnect(memberId: string, socketId: string): void {
    const m = this.members.get(memberId);
    if (!m || m.socketId !== socketId) return; // a newer socket already took over
    m.socketId = null;
    m.media = { mic: false, cam: false };
    this.transport.peerLeft(this.id, memberId);
    this.addLog(`${m.name} disconnected`);
    m.dropTimer = setTimeout(() => this.leave(memberId), this.timing.disconnectGraceMs);
    this.broadcast();
  }

  leave(memberId: string): void {
    const m = this.members.get(memberId);
    if (!m) return;
    clearTimeout(m.dropTimer);
    this.members.delete(memberId);
    this.transport.peerLeft(this.id, memberId);
    this.engine.removePlayer(memberId);
    this.addLog(`${m.name} left the table`);
    if (this.hostId === memberId) this.hostId = this.connectedMembers()[0]?.id ?? [...this.members.keys()][0] ?? '';
    this.broadcastPhotos();
    this.afterEngineChange();
  }

  updateProfile(memberId: string, p: ProfileUpdate): void {
    const m = this.members.get(memberId);
    if (!m) return;
    if (p.name) this.rename(m, p.name);
    if (p.avatar) {
      m.avatar = sanitizeAvatar(p.avatar);
      const player = this.engine.find(memberId);
      if (player) player.avatar = m.avatar;
    }
    if (p.photo !== undefined) {
      m.photo = sanitizePhoto(p.photo);
      this.broadcastPhotos();
    }
    this.broadcast();
  }

  private rename(m: Member, name: string): void {
    const clean = sanitizeName(name);
    if (clean === m.name) return;
    this.addLog(`${m.name} is now ${clean}`);
    m.name = clean;
    const player = this.engine.find(m.id);
    if (player) player.name = clean;
  }

  connectedMembers(): Member[] {
    return [...this.members.values()].filter(m => m.socketId);
  }

  get isEmpty(): boolean {
    return this.connectedMembers().length === 0;
  }

  // ----------------------------------------------------------- admin (anyone)

  start(memberId: string): string | null {
    if (!this.members.has(memberId)) return 'Not at this table';
    if (this.phase === 'playing') return null;
    if (!this.engine.canStartHand()) return 'Need at least 2 players with chips';
    this.phase = 'playing';
    this.paused = false;
    this.engine.startHand();
    this.addLog(`${this.members.get(memberId)!.name} started the game`);
    this.afterEngineChange();
    return null;
  }

  /** Freeze the table: no actions, the turn clock stops, no new hands. */
  pause(memberId: string, paused: boolean): string | null {
    const m = this.members.get(memberId);
    if (!m) return 'Not at this table';
    if (this.phase !== 'playing') return 'The game has not started';
    if (paused === this.paused) return null;

    if (paused) {
      this.paused = true;
      this.pausedBy = m.name;
      if (this.turnDeadline) this.frozenTurnMs = Math.max(1000, this.turnDeadline - Date.now());
      clearTimeout(this.turnTimer);
      this.turnDeadline = null;
      clearTimeout(this.nextHandTimer);
      this.nextHandTimer = undefined;
      this.addLog(`⏸ ${m.name} paused the game`);
    } else {
      this.paused = false;
      this.pausedBy = null;
      this.addLog(`▶ ${m.name} resumed the game`);
      if (this.turnFor) this.startClock(this.turnFor, this.frozenTurnMs ?? this.turnMsFor(this.turnFor));
      this.frozenTurnMs = null;
      this.maybeStartNextHand();
    }
    this.lastActivity = Date.now();
    this.broadcast();
    return null;
  }

  /** Stop play, give everyone a fresh stack (optionally new blinds), back to the lobby. */
  reset(memberId: string, changes: Partial<RoomSettings> = {}): string | null {
    const m = this.members.get(memberId);
    if (!m) return 'Not at this table';
    this.settings = validateSettings({ ...this.settings, ...changes });
    clearTimeout(this.turnTimer);
    clearTimeout(this.nextHandTimer);
    this.nextHandTimer = undefined;
    this.turnFor = null;
    this.turnDeadline = null;
    this.frozenTurnMs = null;
    this.paused = false;
    this.pausedBy = null;
    this.phase = 'lobby';
    this.engine.resetTable({
      smallBlind: this.settings.smallBlind,
      bigBlind: this.settings.bigBlind,
      startingChips: this.settings.startingChips,
    });
    this.addLog(`${m.name} reset the table`);
    this.lastActivity = Date.now();
    this.broadcast();
    return null;
  }

  // ----------------------------------------------------------------- game

  act(memberId: string, action: PlayerAction): string | null {
    if (this.paused) return 'The game is paused';
    try {
      this.engine.act(memberId, action);
    } catch (e) {
      return (e as Error).message;
    }
    this.afterEngineChange();
    return null;
  }

  rebuy(memberId: string): void {
    this.engine.rebuy(memberId);
    this.broadcast();
    this.maybeStartNextHand();
  }

  setMedia(memberId: string, media: MediaState): void {
    const m = this.members.get(memberId);
    if (!m) return;
    m.media = { mic: !!media.mic, cam: !!media.cam };
    this.broadcast();
  }

  sendChat(memberId: string, text: string): void {
    const m = this.members.get(memberId);
    const clean = text.trim().slice(0, 300);
    if (!m || !clean) return;
    this.chat.push({ id: ++this.chatId, from: m.id, name: m.name, text: clean, at: Date.now() });
    if (this.chat.length > 100) this.chat.shift();
    this.broadcast();
  }

  /** Called after anything that may change whose turn it is or end the hand. */
  private afterEngineChange(): void {
    this.lastActivity = Date.now();
    this.armTurnTimer();
    this.maybeStartNextHand();
    this.broadcast();
  }

  private turnMsFor(playerId: string): number {
    const connected = !!this.members.get(playerId)?.socketId;
    // Disconnected players get a short clock so they don't stall the table.
    return connected ? this.settings.turnSeconds * 1000 : this.timing.disconnectedTurnMs;
  }

  private armTurnTimer(): void {
    const current = this.engine.currentPlayer?.id ?? null;
    if (current === this.turnFor) return; // same player still thinking
    clearTimeout(this.turnTimer);
    this.turnFor = current;
    this.turnDeadline = null;
    this.frozenTurnMs = null;
    if (!current) return;
    if (this.paused) {
      this.frozenTurnMs = this.turnMsFor(current); // starts when the game resumes
      return;
    }
    this.startClock(current, this.turnMsFor(current));
  }

  private startClock(playerId: string, ms: number): void {
    clearTimeout(this.turnTimer);
    this.turnDeadline = Date.now() + ms;
    this.turnTimer = setTimeout(() => {
      if (this.paused) return;
      const legal = this.engine.getLegalActions(playerId);
      if (!legal) return;
      this.engine.act(playerId, { type: legal.canCheck ? 'check' : 'fold' });
      this.turnFor = null; // force re-arm even if it's somehow the same player again
      this.afterEngineChange();
    }, ms);
  }

  private maybeStartNextHand(): void {
    if (this.phase !== 'playing' || this.paused || this.engine.isHandInProgress || this.nextHandTimer) return;
    const delay = this.engine.street === 'showdown' ? this.timing.nextHandDelayMs : Math.min(500, this.timing.nextHandDelayMs);
    this.nextHandTimer = setTimeout(() => {
      this.nextHandTimer = undefined;
      if (this.paused || this.engine.isHandInProgress) return;
      if (!this.engine.canStartHand()) {
        this.broadcast(); // wait for rebuys / new players
        return;
      }
      this.engine.startHand();
      this.afterEngineChange();
    }, delay);
  }

  dispose(): void {
    clearTimeout(this.turnTimer);
    clearTimeout(this.nextHandTimer);
    for (const m of this.members.values()) clearTimeout(m.dropTimer);
  }

  // ----------------------------------------------------------------- views

  broadcast(): void {
    for (const m of this.members.values()) {
      if (m.socketId) this.transport.sendState(m.socketId, this.viewFor(m.id));
    }
  }

  private broadcastPhotos(): void {
    const photos: Record<string, string> = {};
    for (const m of this.members.values()) if (m.photo) photos[m.id] = m.photo;
    for (const m of this.members.values()) if (m.socketId) this.transport.sendPhotos(m.socketId, photos);
  }

  viewFor(viewerId: string): TableView {
    const e = this.engine;
    const reveal = e.street === 'showdown' && e.board.length === 5;
    const players: PublicPlayer[] = e.players.map(p => {
      const m = this.members.get(p.id);
      const visible = p.id === viewerId || (reveal && !p.folded);
      return {
        ...p,
        holeCards: p.holeCards.map(c => (visible ? c : null)),
        connected: !!m?.socketId,
        mic: m?.media.mic ?? false,
        cam: m?.media.cam ?? false,
      };
    });

    let turnRemainingMs: number | null = null;
    if (this.paused && this.frozenTurnMs) turnRemainingMs = this.frozenTurnMs;
    else if (this.turnDeadline) turnRemainingMs = Math.max(0, this.turnDeadline - Date.now());

    return {
      roomId: this.id,
      youId: viewerId,
      hostId: this.hostId,
      phase: this.phase,
      paused: this.paused,
      pausedBy: this.pausedBy,
      maxPlayers: MAX_PLAYERS,
      settings: this.settings,
      players,
      board: [...e.board],
      street: e.street,
      dealerIndex: e.dealerIndex,
      smallBlindIndex: e.smallBlindIndex,
      bigBlindIndex: e.bigBlindIndex,
      currentPlayerId: e.currentPlayer?.id ?? null,
      collectedPot: e.collectedPot,
      totalPot: e.totalPot,
      pots: e.pots,
      winners: e.winners,
      handNumber: e.handNumber,
      log: e.log.slice(-60),
      chat: this.chat.slice(-50),
      turnRemainingMs,
      legal: this.paused ? null : e.getLegalActions(viewerId),
    };
  }

  private addLog(text: string): void {
    this.engine.addLog(text);
  }
}

export function sanitizeName(name: string): string {
  return (name ?? '').replace(/[<>]/g, '').trim().slice(0, 16) || 'Player';
}

export function sanitizeAvatar(avatar: string): string {
  return [...String(avatar ?? '')].slice(0, 2).join('') || '🙂';
}

export function sanitizePhoto(photo: string | null | undefined): string | null {
  if (typeof photo !== 'string') return null;
  if (photo.length > MAX_PHOTO_CHARS) return null;
  return /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo) ? photo : null;
}

export function newRoomCode(existing: Set<string>): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  let code: string;
  do {
    code = Array.from(randomBytes(6), b => alphabet[b % alphabet.length]).join('');
  } while (existing.has(code));
  return code;
}

export function validateSettings(s: Partial<RoomSettings> | undefined): RoomSettings {
  const bb = clamp(Math.floor(Number(s?.bigBlind) || 2), 2, 100_000);
  const sb = clamp(Math.floor(Number(s?.smallBlind) || bb / 2), 1, bb);
  return {
    bigBlind: bb,
    smallBlind: sb,
    // Buy-in is any amount from 10 big blinds up to 1,000,000.
    startingChips: clamp(Math.floor(Number(s?.startingChips) || bb * 100), bb * 10, 1_000_000),
    turnSeconds: clamp(Math.floor(Number(s?.turnSeconds) || 30), 10, 120),
  };
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}
