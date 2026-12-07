import { randomBytes, randomUUID } from 'node:crypto';
import { PlayerAction } from '../../src/app/poker/models';
import { PokerEngine } from '../../src/app/poker/poker-engine';
import { ChatMessage, MediaState, PublicPlayer, RoomSettings, TableView } from '../../src/app/poker/protocol';

export const MAX_PLAYERS = 9;
export interface RoomTiming {
  nextHandDelayMs: number;
  disconnectGraceMs: number;
  disconnectedTurnMs: number;
}
const DEFAULT_TIMING: RoomTiming = { nextHandDelayMs: 5000, disconnectGraceMs: 2 * 60_000, disconnectedTurnMs: 5000 };

/** How the room talks to the outside world (Socket.IO in production, a fake in tests). */
export interface Transport {
  sendState(socketId: string, view: TableView): void;
  peerLeft(roomId: string, peerId: string): void;
}

interface Member {
  id: string;
  token: string;
  name: string;
  avatar: string;
  socketId: string | null;
  media: MediaState;
  dropTimer?: ReturnType<typeof setTimeout>;
}

/**
 * One poker table. The server's engine is the single source of truth:
 * clients only send intentions (act/start/rebuy) and receive views.
 */
export class Room {
  readonly engine: PokerEngine;
  readonly members = new Map<string, Member>();
  hostId = '';
  phase: 'lobby' | 'playing' = 'lobby';
  chat: ChatMessage[] = [];
  lastActivity = Date.now();

  private chatId = 0;
  private turnTimer?: ReturnType<typeof setTimeout>;
  private turnDeadline: number | null = null;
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
  join(socketId: string, name: string, avatar: string, token?: string): Member | null {
    this.lastActivity = Date.now();
    const existing = token ? [...this.members.values()].find(m => m.token === token) : undefined;

    if (existing) {
      clearTimeout(existing.dropTimer);
      existing.socketId = socketId;
      existing.name = name || existing.name;
      this.addLog(`${existing.name} reconnected`);
      this.broadcast();
      return existing;
    }
    if (this.members.size >= MAX_PLAYERS) return null;

    const member: Member = {
      id: randomUUID(),
      token: randomBytes(16).toString('hex'),
      name: sanitizeName(name),
      avatar: avatar || '🙂',
      socketId,
      media: { mic: false, cam: false },
    };
    this.members.set(member.id, member);
    if (!this.hostId) this.hostId = member.id;
    this.engine.addPlayer({ id: member.id, name: member.name, avatar: member.avatar });
    this.addLog(`${member.name} joined the table`);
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
    this.afterEngineChange();
  }

  connectedMembers(): Member[] {
    return [...this.members.values()].filter(m => m.socketId);
  }

  get isEmpty(): boolean {
    return this.connectedMembers().length === 0;
  }

  // ----------------------------------------------------------------- game

  start(memberId: string): string | null {
    if (memberId !== this.hostId) return 'Only the host can start the game';
    if (this.phase === 'playing') return null;
    if (!this.engine.canStartHand()) return 'Need at least 2 players with chips';
    this.phase = 'playing';
    this.engine.startHand();
    this.afterEngineChange();
    return null;
  }

  act(memberId: string, action: PlayerAction): string | null {
    try {
      this.engine.act(memberId, action);
    } catch (e) {
      return (e as Error).message;
    }
    this.afterEngineChange();
    return null;
  }

  /** Host only: stop play, give everyone a fresh stack, back to the lobby so the host can deal again. */
  reset(memberId: string, changes: Partial<RoomSettings> = {}): string | null {
    if (memberId !== this.hostId) return 'Only the host can reset the table';
    this.settings = validateSettings({ ...this.settings, ...changes });
    clearTimeout(this.turnTimer);
    clearTimeout(this.nextHandTimer);
    this.nextHandTimer = undefined;
    this.turnFor = null;
    this.turnDeadline = null;
    this.phase = 'lobby';
    this.engine.resetTable({
      smallBlind: this.settings.smallBlind,
      bigBlind: this.settings.bigBlind,
      startingChips: this.settings.startingChips,
    });
    this.lastActivity = Date.now();
    this.broadcast();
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

  private armTurnTimer(): void {
    const current = this.engine.currentPlayer?.id ?? null;
    if (current === this.turnFor) return; // same player still thinking
    clearTimeout(this.turnTimer);
    this.turnFor = current;
    this.turnDeadline = null;
    if (!current) return;

    // Disconnected players get a short clock so they don't stall the table.
    const connected = !!this.members.get(current)?.socketId;
    const ms = connected ? this.settings.turnSeconds * 1000 : this.timing.disconnectedTurnMs;
    this.turnDeadline = Date.now() + ms;
    this.turnTimer = setTimeout(() => {
      const legal = this.engine.getLegalActions(current);
      if (!legal) return;
      this.engine.act(current, { type: legal.canCheck ? 'check' : 'fold' });
      this.turnFor = null; // force re-arm even if it's somehow the same player again
      this.afterEngineChange();
    }, ms);
  }

  private maybeStartNextHand(): void {
    if (this.phase !== 'playing' || this.engine.isHandInProgress || this.nextHandTimer) return;
    const delay = this.engine.street === 'showdown' ? this.timing.nextHandDelayMs : Math.min(500, this.timing.nextHandDelayMs);
    this.nextHandTimer = setTimeout(() => {
      this.nextHandTimer = undefined;
      if (this.engine.isHandInProgress) return;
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

    return {
      roomId: this.id,
      youId: viewerId,
      hostId: this.hostId,
      phase: this.phase,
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
      turnRemainingMs: this.turnDeadline ? Math.max(0, this.turnDeadline - Date.now()) : null,
      legal: e.getLegalActions(viewerId),
    };
  }

  private addLog(text: string): void {
    // Reuse the engine log so table events and hand history appear together.
    this.engine.addLog(text);
  }
}

export function sanitizeName(name: string): string {
  return (name ?? '').replace(/[<>]/g, '').trim().slice(0, 16) || 'Player';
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
