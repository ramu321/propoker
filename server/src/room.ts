import { randomBytes, randomUUID } from 'node:crypto';
import { Card, PlayerAction } from '../../src/app/poker/models';
import { describeHand } from '../../src/app/poker/hand-evaluator';
import { cardToString } from '../../src/app/poker/deck';
import { AUTO_THEME, THEMES, findTheme } from '../../src/app/poker/themes';
import { EngineSnapshot, PokerEngine } from '../../src/app/poker/poker-engine';
import {
  ChatMessage, HistoryResponse, MediaState, ProfileUpdate, PublicPlayer, RoomSettings, StoredHand, TableView,
} from '../../src/app/poker/protocol';
import { Store } from './store';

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
  /** Tell one client the room no longer exists. */
  closed(socketId: string, reason: string): void;
}

/** Everything about a live table, saved to the database so a restart continues the game. */
export interface RoomSnapshot {
  v: 1;
  id: string;
  key: string;
  named: boolean;
  settings: RoomSettings;
  hostId: string;
  phase: 'lobby' | 'playing';
  paused: boolean;
  pausedBy: string | null;
  chat: ChatMessage[];
  chatId: number;
  sessionId: string;
  sessionSaved: boolean;
  handStart: HandStart | null;
  lastSavedHand: number;
  pendingHand: StoredHand | null;
  shown: string[];
  members: { id: string; userId?: string; token: string; name: string; avatar: string }[];
  engine: EngineSnapshot;
  turnFor: string | null;
  turnRemainingMs: number | null;
  savedAt: number;
}

/** After a restart, players have this long to come back before their seat is given up. */
const RESTORE_GRACE_MS = 15 * 60_000;
const SNAPSHOT_DEBOUNCE_MS = 300;

export interface RoomOptions {
  /** Lower-case lookup key (defaults to the lower-cased id). */
  key?: string;
  /** Permanent, PIN-protected room. */
  named?: boolean;
  /** Where hands are saved (null = don't save). */
  store?: Store | null;
}

/** Snapshot taken when a hand is dealt, used to build the saved hand record. */
interface HandStart {
  handNumber: number;
  startedAt: number;
  firstLogId: number;
  smallBlind: number;
  bigBlind: number;
  players: { id: string; userId?: string; name: string; seat: number; startChips: number; cards: Card[] }[];
}

interface Member {
  id: string;
  /** Account id for signed-in players. */
  userId?: string;
  token: string;
  name: string;
  avatar: string;
  photo: string | null;
  socketId: string | null;
  media: MediaState;
  dropTimer?: ReturnType<typeof setTimeout>;
  /** When the socket dropped (for the "is back" notice). */
  disconnectedAt?: number;
}

/** A dropped player who comes back after this long gets an "is back" notice in chat. */
const BACK_NOTICE_MS = 15_000;

/**
 * One poker table. The server's engine is the single source of truth:
 * clients only send intentions (act/start/pause/reset…) and receive views.
 * Every seated player can use the admin controls (start, pause, reset).
 */
export class Room {
  engine: PokerEngine;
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

  readonly key: string;
  readonly named: boolean;
  private store: Store | null;
  /** Current play session; a reset starts a new one. */
  sessionId: string = randomUUID();
  private sessionSaved = false;
  private handStart: HandStart | null = null;
  private lastSavedHand = 0;
  /**
   * The finished hand waits here until the next deal, so cards a player chooses to show
   * after the hand ("Show my cards") are included when it's written to storage.
   */
  private pendingHand: StoredHand | null = null;
  /** Players who chose to show their cards after the current hand ended. */
  private shown = new Set<string>();
  /** Database writes run in order, never blocking the game. */
  private persist: Promise<void> = Promise.resolve();
  private snapshotTimer?: ReturnType<typeof setTimeout>;
  /** Restored after a restart: paused until everyone in the hand is back. */
  private waitingForReturn = false;

  constructor(
    readonly id: string,
    public settings: RoomSettings,
    private transport: Transport,
    private timing: RoomTiming = DEFAULT_TIMING,
    options: RoomOptions = {},
  ) {
    this.key = options.key ?? id.toLowerCase();
    this.named = !!options.named;
    this.store = options.store ?? null;
    this.engine = new PokerEngine({
      smallBlind: settings.smallBlind,
      bigBlind: settings.bigBlind,
      startingChips: settings.startingChips,
    });
  }

  // ------------------------------------------------------------ membership

  /**
   * Join or re-join. A returning player is recognised by their reconnect token or, when signed
   * in, by their account — so the same person always gets the same seat, on any device.
   * Returns null when the table is full.
   */
  join(
    socketId: string, name: string, avatar: string, token?: string, photo?: string | null,
    opts: { userId?: string; chips?: number | null } = {},
  ): Member | null {
    this.lastActivity = Date.now();
    const members = [...this.members.values()];
    const existing = (opts.userId && members.find(m => m.userId === opts.userId))
      || (token ? members.find(m => m.token === token) : undefined);

    if (existing) {
      clearTimeout(existing.dropTimer);
      const wasAwayLong = !existing.socketId && !!existing.disconnectedAt && Date.now() - existing.disconnectedAt > BACK_NOTICE_MS;
      existing.disconnectedAt = undefined;
      if (existing.socketId && existing.socketId !== socketId) {
        // Same player opened the table somewhere else: move the seat to the new device.
        this.transport.closed(existing.socketId, 'You joined this table from another device');
        this.transport.peerLeft(this.key, existing.id);
      }
      existing.socketId = socketId;
      if (opts.userId) existing.userId = opts.userId;
      if (name) this.rename(existing, name);
      if (avatar) existing.avatar = sanitizeAvatar(avatar);
      if (photo !== undefined) existing.photo = sanitizePhoto(photo);
      this.addLog(`${existing.name} is back`);
      if (wasAwayLong) this.announce(existing, 'back');
      this.broadcastPhotos();
      this.broadcast();
      this.maybeAutoResume();
      return existing;
    }
    if (this.members.size >= MAX_PLAYERS) return null;

    const member: Member = {
      id: randomUUID(),
      userId: opts.userId,
      token: randomBytes(16).toString('hex'),
      name: sanitizeName(name),
      avatar: sanitizeAvatar(avatar),
      photo: sanitizePhoto(photo),
      socketId,
      media: { mic: false, cam: false },
    };
    this.members.set(member.id, member);
    if (!this.hostId) this.hostId = member.id;
    const chips = typeof opts.chips === 'number' && opts.chips >= 0 ? opts.chips : undefined;
    this.engine.addPlayer({ id: member.id, name: member.name, avatar: member.avatar }, chips);
    this.addLog(chips !== undefined ? `${member.name} is back with ${chips} chips` : `${member.name} joined the table`);
    this.announce(member, chips !== undefined ? 'back' : 'join');
    this.saveStacks([member]);
    this.broadcastPhotos();
    this.broadcast();
    this.maybeStartNextHand();
    return member;
  }

  /** Remember signed-in players' chip counts so they get them back later (even after a restart). */
  private saveStacks(only?: Member[]): void {
    const rows = (only ?? [...this.members.values()])
      .filter(m => m.userId)
      .map(m => ({ userId: m.userId!, chips: this.engine.find(m.id)?.chips ?? 0 }));
    if (rows.length) this.queue(st => st.saveStacks(this.key, rows));
  }

  /** Socket dropped: keep the seat for a grace period so the player can reconnect. */
  disconnect(memberId: string, socketId: string): void {
    const m = this.members.get(memberId);
    if (!m || m.socketId !== socketId) return; // a newer socket already took over
    m.socketId = null;
    m.disconnectedAt = Date.now();
    m.media = { mic: false, cam: false };
    this.transport.peerLeft(this.key, memberId);
    this.addLog(`${m.name} disconnected`);
    m.dropTimer = setTimeout(() => this.leave(memberId), this.timing.disconnectGraceMs);
    this.broadcast();
  }

  leave(memberId: string): void {
    const m = this.members.get(memberId);
    if (!m) return;
    clearTimeout(m.dropTimer);
    this.saveStacks([m]); // chips already in the pot stay there
    this.members.delete(memberId);
    this.transport.peerLeft(this.key, memberId);
    this.engine.removePlayer(memberId);
    this.addLog(`${m.name} left the table`);
    this.announce(m, 'leave');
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
    this.dealHand();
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
      this.resumeGame(`▶ ${m.name} resumed the game`);
      return null;
    }
    this.lastActivity = Date.now();
    this.broadcast();
    return null;
  }

  private resumeGame(logText: string): void {
    this.paused = false;
    this.pausedBy = null;
    this.waitingForReturn = false;
    this.addLog(logText);
    if (this.turnFor) this.startClock(this.turnFor, this.frozenTurnMs ?? this.turnMsFor(this.turnFor));
    this.frozenTurnMs = null;
    this.maybeStartNextHand();
    this.lastActivity = Date.now();
    this.broadcast();
  }

  /** After a restart: carry on automatically once everyone seated in the hand has reconnected. */
  private maybeAutoResume(): void {
    if (!this.waitingForReturn) return;
    const seated = this.engine.players.filter(p => !p.sittingOut && (p.holeCards.length === 2 || !this.engine.isHandInProgress));
    if (seated.length && seated.every(p => this.members.get(p.id)?.socketId)) {
      this.resumeGame('▶ Everyone is back — game resumed');
    }
  }

  /** Change the table theme for everyone. Permanent rooms remember it. */
  setTheme(memberId: string, theme: string): string | null {
    const m = this.members.get(memberId);
    if (!m) return 'Not at this table';
    if (!validTheme(theme)) return 'Unknown theme';
    if (theme === this.settings.theme) return null;
    this.settings = { ...this.settings, theme };
    this.addLog(`${m.name} changed the table theme to ${theme === AUTO_THEME ? 'Auto (holidays)' : findTheme(theme).name}`);
    if (this.named) this.queue(st => st.updateRoomSettings(this.key, this.settings));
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
    this.commitPendingHand();
    this.shown.clear();
    this.handStart = null;
    this.startNewSession();
    if (this.named) this.queue(st => st.updateRoomSettings(this.key, this.settings));
    this.engine.resetTable({
      smallBlind: this.settings.smallBlind,
      bigBlind: this.settings.bigBlind,
      startingChips: this.settings.startingChips,
    });
    this.queue(st => st.clearStacks(this.key));
    this.saveStacks();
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
    const m = this.members.get(memberId);
    if (m) this.saveStacks([m]);
    this.broadcast();
    this.maybeStartNextHand();
  }

  setMedia(memberId: string, media: MediaState): void {
    const m = this.members.get(memberId);
    if (!m) return;
    m.media = { mic: !!media.mic, cam: !!media.cam };
    this.broadcast();
  }

  /** "Joined / left the table" notice in the chat (the table also shows it on the board). */
  private announce(m: Member, kind: 'join' | 'back' | 'leave'): void {
    const text = kind === 'join' ? `👋 ${m.name} joined the table`
      : kind === 'back' ? `👋 ${m.name} is back at the table`
      : `🚪 ${m.name} left the table`;
    this.chat.push({ id: ++this.chatId, from: m.id, name: m.name, text, at: Date.now(), system: kind === 'leave' ? 'leave' : 'join' });
    if (this.chat.length > 100) this.chat.shift();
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
    this.maybeSaveHand();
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
      this.dealHand();
      this.afterEngineChange();
    }, delay);
  }

  /** Send everyone back to the lobby and stop all timers (room deleted). */
  close(reason: string): void {
    for (const m of this.members.values()) {
      clearTimeout(m.dropTimer);
      if (m.socketId) this.transport.closed(m.socketId, reason);
    }
    this.pendingHand = null; // the room's history is being deleted
    clearTimeout(this.snapshotTimer);
    this.queue(st => st.deleteLiveState(this.key));
    this.store = null;
    clearTimeout(this.turnTimer);
    clearTimeout(this.nextHandTimer);
    this.members.clear();
  }

  dispose(): void {
    this.commitPendingHand();
    if (this.snapshotTimer) this.saveSnapshotNow();
    if (this.sessionSaved) {
      const id = this.sessionId;
      this.queue(st => st.endSession(id, Date.now()));
    }
    clearTimeout(this.turnTimer);
    clearTimeout(this.nextHandTimer);
    for (const m of this.members.values()) clearTimeout(m.dropTimer);
  }

  // ------------------------------------------------------- saved hand history

  private dealHand(): void {
    this.commitPendingHand();
    this.shown.clear();
    this.engine.startHand();
    const e = this.engine;
    const firstLogId = [...e.log].reverse().find(l => l.kind === 'deal')?.id ?? 0;
    this.handStart = {
      handNumber: e.handNumber,
      startedAt: Date.now(),
      firstLogId,
      smallBlind: e.config.smallBlind,
      bigBlind: e.config.bigBlind,
      players: e.players
        .filter(p => p.holeCards.length === 2)
        .map(p => ({
          id: p.id, userId: this.members.get(p.id)?.userId, name: p.name, seat: p.seat,
          startChips: p.chips + p.totalCommitted, cards: [...p.holeCards],
        })),
    };
  }

  /** When a hand has just finished, save it (with every player's cards) to the store. */
  private maybeSaveHand(): void {
    const start = this.handStart;
    const e = this.engine;
    if (!this.store || !start || e.street !== 'showdown' || e.handNumber !== start.handNumber) return;
    if (this.lastSavedHand === start.handNumber) return;
    this.lastSavedHand = start.handNumber;

    const reveal = e.board.length === 5;
    const hand: StoredHand = {
      id: `${this.sessionId}:${start.handNumber}`,
      sessionId: this.sessionId,
      roomKey: this.key,
      roomName: this.id,
      handNumber: start.handNumber,
      startedAt: start.startedAt,
      endedAt: Date.now(),
      smallBlind: start.smallBlind,
      bigBlind: start.bigBlind,
      board: [...e.board],
      pots: e.pots.map(p => ({ ...p })),
      winners: e.winners.map(w => ({ ...w })),
      actions: e.log
        .filter(l => l.id >= start.firstLogId && l.kind && l.kind !== 'info')
        .map(l => ({ kind: l.kind!, text: l.text, ...(l.playerId ? { playerId: l.playerId } : {}) })),
      players: start.players.map(sp => {
        const p = e.find(sp.id);
        const endChips = p?.chips ?? 0;
        const folded = p ? p.folded : true;
        const showed = reveal && !folded;
        const desc = showed ? describeHand([...sp.cards, ...e.board]) : null;
        return {
          id: sp.id, ...(sp.userId ? { userId: sp.userId } : {}), name: sp.name, seat: sp.seat, startChips: sp.startChips, endChips,
          net: endChips - sp.startChips, cards: sp.cards, folded, showed,
          handName: desc ? `${desc.name}, ${desc.detail}` : null,
        };
      }),
    };

    if (!this.sessionSaved) {
      this.sessionSaved = true;
      const session = { id: this.sessionId, roomKey: this.key, roomName: this.id, startedAt: start.startedAt };
      this.queue(st => st.createSession(session));
    }
    this.pendingHand = hand;
    this.saveStacks();
  }

  /** Write the finished hand (including any cards shown afterwards) to storage. */
  private commitPendingHand(): void {
    const hand = this.pendingHand;
    if (!hand) return;
    this.pendingHand = null;
    this.queue(st => st.saveHand(hand));
  }

  /**
   * After a hand ends (before the next deal), a player may reveal their hole cards to the
   * table — e.g. after folding, or to show a bluff when everyone else folded.
   */
  showCards(memberId: string): string | null {
    const e = this.engine;
    const p = e.find(memberId);
    if (!p || !this.members.has(memberId)) return 'Not at this table';
    if (e.street !== 'showdown' || this.phase !== 'playing') return 'You can show your cards once the hand is over';
    if (p.holeCards.length !== 2) return 'You were not dealt into this hand';
    const alreadyVisible = e.board.length === 5 && !p.folded;
    if (alreadyVisible || this.shown.has(memberId)) return null;

    this.shown.add(memberId);
    const desc = describeHand([...p.holeCards, ...e.board]);
    const cardText = p.holeCards.map(cardToString).join(' ');
    e.addLog(`${p.name} shows ${cardText}${desc ? ` (${desc.name})` : ''}`, 'show', p.id);

    const row = this.pendingHand?.players.find(x => x.id === memberId);
    if (row) {
      row.showed = true;
      row.handName = desc ? `${desc.name}, ${desc.detail}` : row.handName;
    }
    this.lastActivity = Date.now();
    this.broadcast();
    return null;
  }

  private startNewSession(): void {
    if (this.sessionSaved) {
      const id = this.sessionId;
      this.queue(st => st.endSession(id, Date.now()));
    }
    this.sessionId = randomUUID();
    this.sessionSaved = false;
  }

  /** Run a storage write after the previous ones. The store is captured now, so writes queued
   *  just before the room closes still complete. */
  private queue(task: (store: Store) => Promise<void>): void {
    const store = this.store;
    if (!store) return;
    this.persist = this.persist.then(() => task(store)).catch(err => console.error(`[room ${this.id}] storage error:`, err));
  }

  /** Wait for pending saves (used by tests and before shutdown). */
  flush(): Promise<void> {
    return this.persist;
  }

  /**
   * Saved hands for this room. Other players' hole cards are hidden unless they were shown
   * (at showdown or with "Show my cards") — the same information everyone saw at the table.
   */
  async history(viewerId: string, sessionId?: string): Promise<HistoryResponse> {
    if (!this.store) return { sessions: [], sessionId: null, hands: [], youId: viewerId };
    const viewerUser = this.members.get(viewerId)?.userId;
    const canSee = (p: { id: string; userId?: string; showed: boolean }) =>
      p.showed || p.id === viewerId || (!!viewerUser && p.userId === viewerUser);
    await this.flush();
    const sessions = await this.store.listSessions(this.key, 30);
    const wanted = sessionId && sessions.some(s => s.id === sessionId) ? sessionId : this.sessionId;
    const hands = sessions.some(s => s.id === wanted) ? await this.store.listHands(wanted, 300) : [];
    // Include the hand that just finished (saved at the next deal).
    const pending = this.pendingHand;
    if (pending && pending.sessionId === wanted && !hands.some(h => h.id === pending.id)) {
      hands.push(pending);
      const s = sessions.find(x => x.id === wanted);
      if (s) s.handCount++;
    }
    return {
      sessions,
      sessionId: wanted,
      youId: viewerId,
      hands: hands.map(h => ({
        ...h,
        players: h.players.map(p => ({ ...p, cards: canSee(p) ? p.cards : p.cards.map(() => null) })),
      })),
    };
  }

  // ----------------------------------------------------------------- views

  broadcast(): void {
    for (const m of this.members.values()) {
      if (m.socketId) this.transport.sendState(m.socketId, this.viewFor(m.id));
    }
    this.scheduleSnapshot();
  }

  // ------------------------------------------------------- live state in the DB

  /** Every change ends in broadcast(), so this saves the table shortly after each change. */
  private scheduleSnapshot(): void {
    if (!this.store) return;
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => this.saveSnapshotNow(), SNAPSHOT_DEBOUNCE_MS);
  }

  private saveSnapshotNow(): void {
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = undefined;
    if (!this.store) return;
    const snap = this.snapshot();
    this.queue(st => st.saveLiveState(this.key, this.named, snap));
  }

  snapshot(): RoomSnapshot {
    let turnRemainingMs: number | null = null;
    if (this.paused) turnRemainingMs = this.frozenTurnMs;
    else if (this.turnDeadline) turnRemainingMs = Math.max(1000, this.turnDeadline - Date.now());
    return {
      v: 1,
      id: this.id, key: this.key, named: this.named, settings: this.settings, hostId: this.hostId,
      phase: this.phase, paused: this.paused, pausedBy: this.pausedBy,
      chat: this.chat, chatId: this.chatId,
      sessionId: this.sessionId, sessionSaved: this.sessionSaved,
      handStart: this.handStart, lastSavedHand: this.lastSavedHand, pendingHand: this.pendingHand,
      shown: [...this.shown],
      // Photos and live connections aren't saved; players resend them when they reconnect.
      members: [...this.members.values()].map(m => ({ id: m.id, userId: m.userId, token: m.token, name: m.name, avatar: m.avatar })),
      engine: this.engine.toSnapshot(),
      turnFor: this.turnFor,
      turnRemainingMs,
      savedAt: Date.now(),
    };
  }

  /**
   * Rebuild a table from the database after a restart. Nobody is connected yet, so a game in
   * progress comes back paused and carries on by itself once everyone in the hand has returned
   * (or anyone presses Resume). Players who don't return within 15 minutes lose their seat.
   */
  static restore(snap: RoomSnapshot, transport: Transport, timing: RoomTiming = DEFAULT_TIMING, store: Store | null = null): Room {
    const r = new Room(snap.id, snap.settings, transport, timing, { key: snap.key, named: snap.named, store });
    r.engine = PokerEngine.fromSnapshot(snap.engine);
    r.hostId = snap.hostId;
    r.phase = snap.phase;
    r.chat = snap.chat ?? [];
    r.chatId = snap.chatId ?? 0;
    r.sessionId = snap.sessionId;
    r.sessionSaved = snap.sessionSaved;
    r.handStart = snap.handStart;
    r.lastSavedHand = snap.lastSavedHand;
    r.pendingHand = snap.pendingHand;
    r.shown = new Set(snap.shown ?? []);
    for (const m of snap.members) {
      const member: Member = { ...m, photo: null, socketId: null, media: { mic: false, cam: false } };
      member.dropTimer = setTimeout(() => r.leave(member.id), Math.max(timing.disconnectGraceMs, RESTORE_GRACE_MS));
      r.members.set(member.id, member);
    }
    r.turnFor = snap.turnFor;
    if (r.phase === 'playing') {
      // Freeze everything until players are back.
      r.paused = true;
      r.waitingForReturn = true;
      r.pausedBy = snap.paused ? snap.pausedBy : 'the server restarting — waiting for everyone to return';
      r.frozenTurnMs = snap.turnFor ? snap.turnRemainingMs ?? r.settings.turnSeconds * 1000 : null;
      if (snap.paused) r.waitingForReturn = false; // it was paused on purpose: wait for Resume
    }
    r.engine.addLog('♻ Table restored after a server restart');
    r.lastActivity = Date.now();
    return r;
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
      const visible = p.id === viewerId || (reveal && !p.folded) || this.shown.has(p.id);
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
      named: this.named,
      sessionId: this.sessionId,
      shownIds: [...this.shown],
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
    // Buy-in is any amount from 10 big blinds up to 1,000,000 (default $1,000).
    startingChips: clamp(Math.floor(Number(s?.startingChips) || 1000), bb * 10, 1_000_000),
    turnSeconds: clamp(Math.floor(Number(s?.turnSeconds) || 30), 10, 120),
    theme: validTheme(s?.theme) ? s!.theme! : AUTO_THEME,
  };
}

export function validTheme(theme: unknown): theme is string {
  return typeof theme === 'string' && (theme === AUTO_THEME || THEMES.some(t => t.id === theme));
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}
