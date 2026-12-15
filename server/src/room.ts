import { randomBytes, randomUUID } from 'node:crypto';
import { Card, PlayerAction } from '../../src/app/poker/models';
import { describeHand } from '../../src/app/poker/hand-evaluator';
import { cardToString } from '../../src/app/poker/deck';
import { AUTO_THEME, THEMES, findTheme } from '../../src/app/poker/themes';
import { EngineSnapshot, PokerEngine } from '../../src/app/poker/poker-engine';
import {
  ChatMessage, HistoryResponse, LedgerRow, MediaState, ProfileUpdate, PublicPlayer, RoomSettings, Spectator, StoredHand, TableView,
} from '../../src/app/poker/protocol';
import { Store } from './store';

/** Seats at the table. */
export const MAX_PLAYERS = 10;
/** People in the room including those watching (everyone is in the video call, so keep it sane). */
export const MAX_MEMBERS = 30;
/** Profile photos are sent as small data URLs (the client resizes to ~96px). */
const MAX_PHOTO_CHARS = 60_000;

export interface RoomTiming {
  /** Overrides the table's "seconds between hands" setting (tests use a tiny value). */
  nextHandDelayMs?: number;
  disconnectGraceMs: number;
  disconnectedTurnMs: number;
}
const DEFAULT_TIMING: RoomTiming = { disconnectGraceMs: 2 * 60_000, disconnectedTurnMs: 5000 };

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
  members: {
    id: string; userId?: string; token: string; name: string; avatar: string;
    seated?: boolean; pendingChips?: number; wantsSeat?: boolean; standPending?: boolean;
  }[];
  ledger?: [string, LedgerEntry][];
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

/** Money for one person this session. Guests are matched by name, signed-in players by account. */
interface LedgerEntry {
  name: string;
  buyIn: number;
  /** Chips they walked away with (null while at the table). Coming back gives them these chips. */
  leftWith: number | null;
}

interface Member {
  id: string;
  /** Has one of the 10 seats (others watch until a seat opens). */
  seated: boolean;
  /** Watching but wants a seat: sits down automatically when one opens (in join order). */
  wantsSeat: boolean;
  /** Asked to stand up during a hand they're still playing: done when the hand ends. */
  standPending?: boolean;
  /** Saved chips to sit down with once a seat opens. */
  pendingChips?: number;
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
  private nextHandAt: number | null = null;
  /** Buy-ins and cash-outs this session, keyed by ledgerKey(). */
  private ledger = new Map<string, LedgerEntry>();
  /** Chips of people who left during the current hand (for the saved hand record). */
  private leftChips = new Map<string, number>();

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
    opts: { userId?: string; chips?: number | null; watch?: boolean } = {},
  ): Member | null {
    this.lastActivity = Date.now();
    const members = [...this.members.values()];
    const wanted = sanitizeName(name).toLowerCase();
    const existing = (opts.userId && members.find(m => m.userId === opts.userId))
      || (token ? members.find(m => m.token === token) : undefined)
      // A guest coming back under the same name (e.g. switched from computer to phone) while
      // their old connection is gone gets their old seat back instead of a second buy-in.
      || (!opts.userId ? members.find(m => !m.userId && !m.socketId && m.name.toLowerCase() === wanted) : undefined);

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
      if (wasAwayLong) this.notice(existing, 'join', `👋 ${existing.name} is back at the table`);
      this.broadcastPhotos();
      this.broadcast();
      this.maybeAutoResume();
      return existing;
    }
    if (this.members.size >= MAX_MEMBERS) return null;

    // Two different people with the same name: the newcomer gets "Name 2" so their money stays separate.
    let uniqueName = sanitizeName(name);
    if (!opts.userId) {
      const taken = new Set(members.map(m => m.name.toLowerCase()));
      for (let n = 2; taken.has(uniqueName.toLowerCase()); n++) uniqueName = sanitizeName(`${sanitizeName(name).slice(0, 17)} ${n}`);
    }
    const member: Member = {
      id: randomUUID(),
      seated: false,
      wantsSeat: !opts.watch,
      userId: opts.userId,
      token: randomBytes(16).toString('hex'),
      name: uniqueName,
      avatar: sanitizeAvatar(avatar),
      photo: sanitizePhoto(photo),
      socketId,
      media: { mic: false, cam: false },
    };
    this.members.set(member.id, member);
    if (!this.hostId) this.hostId = member.id;
    const chips = typeof opts.chips === 'number' && opts.chips >= 0 ? opts.chips : undefined;
    // Signed in now but played as a guest earlier this session: keep one money row.
    if (opts.userId) {
      const guestKey = `n:${member.name.toLowerCase()}`;
      const guest = this.ledger.get(guestKey);
      const stillSeated = members.some(m => !m.userId && m.name.toLowerCase() === member.name.toLowerCase());
      if (guest && !stillSeated && !this.ledger.has(`u:${opts.userId}`)) {
        this.ledger.delete(guestKey);
        this.ledger.set(`u:${opts.userId}`, guest);
      }
    }
    if (opts.watch) {
      member.pendingChips = chips;
      this.addLog(`${member.name} is watching`);
      this.notice(member, 'join', `👀 ${member.name} joined to watch`);
    } else if (this.engine.seatedCount < MAX_PLAYERS) {
      this.seat(member, chips, 'join');
    } else {
      member.pendingChips = chips;
      const place = [...this.members.values()].filter(m => !m.seated).length;
      this.addLog(`${member.name} is watching (table full)`);
      this.notice(member, 'join', `👀 ${member.name} joined to watch — all ${MAX_PLAYERS} seats are taken (#${place} in line for a seat)`);
    }
    this.broadcastPhotos();
    this.broadcast();
    this.maybeStartNextHand();
    return member;
  }

  private ledgerKey(m: Member): string {
    return m.userId ? `u:${m.userId}` : `n:${m.name.toLowerCase()}`;
  }

  /**
   * Give someone a seat. Chips: their saved stack (signed in), or what they left with earlier
   * this session, or a fresh buy-in.
   */
  private seat(m: Member, saved: number | undefined, how: 'join' | 'line' | 'sit', chair?: number): void {
    const key = this.ledgerKey(m);
    let entry = this.ledger.get(key);
    let chips: number;
    let returning = false;
    if (saved !== undefined && entry) {
      chips = saved;
      returning = true;
    } else if (saved !== undefined) {
      chips = saved;
      entry = { name: m.name, buyIn: chips, leftWith: null };
    } else if (entry && entry.leftWith !== null) {
      chips = entry.leftWith;
      returning = true;
    } else {
      chips = this.settings.startingChips;
      if (entry) entry.buyIn += chips;
      else entry = { name: m.name, buyIn: chips, leftWith: null };
    }
    // Coming back with nothing left: buy in again rather than sitting there with $0.
    if (chips === 0) {
      chips = this.settings.startingChips;
      entry.buyIn += chips;
      returning = false;
    }
    entry.name = m.name;
    entry.leftWith = null;
    this.ledger.set(key, entry);
    m.seated = true;
    m.wantsSeat = true;
    m.standPending = false;
    m.pendingChips = undefined;
    this.engine.addPlayer({ id: m.id, name: m.name, avatar: m.avatar }, chips, chair);
    this.addLog(returning ? `${m.name} is back with $${chips}` : `${m.name} sits down with $${chips}`);
    const verb = how === 'line' ? `🪑 ${m.name} took a seat` : how === 'sit' ? `🪑 ${m.name} sat down`
      : returning ? `👋 ${m.name} is back` : `👋 ${m.name} joined the table`;
    this.notice(m, 'join', returning
      ? `${verb} with ${money(chips)} · bought in ${money(entry.buyIn)} so far`
      : `${verb} · buy-in ${money(chips)}${entry.buyIn > chips ? ` (total ${money(entry.buyIn)})` : ''}`);
    this.saveStacks([m]);
  }

  /** A seat opened up: the next person in line sits down. */
  private seatFromLine(): void {
    while (this.engine.seatedCount < MAX_PLAYERS) {
      const next = [...this.members.values()].find(m => !m.seated && m.wantsSeat && m.socketId);
      if (!next) return;
      this.seat(next, next.pendingChips, 'line');
    }
  }

  /** A watcher takes a seat now, or joins the line if the table is full. */
  sitDown(memberId: string, chair?: number): string | null {
    const m = this.members.get(memberId);
    if (!m) return 'Not at this table';
    if (m.seated) {
      if (m.standPending) {
        m.standPending = false; // changed their mind
        this.broadcast();
      }
      return null;
    }
    if (chair !== undefined && this.engine.players.some(p => p.seat === chair && p.id !== memberId)) {
      return 'Someone just took that chair — pick another';
    }
    m.wantsSeat = true;
    if (this.engine.seatedCount < MAX_PLAYERS) {
      this.seat(m, m.pendingChips, 'sit', chair);
    } else {
      this.notice(m, 'join', `🪑 ${m.name} is waiting for a seat`);
    }
    this.afterEngineChange();
    return null;
  }

  /** Leave your seat but stay to watch (chips are kept for when you sit down again). */
  standUp(memberId: string): string | null {
    const m = this.members.get(memberId);
    if (!m) return 'Not at this table';
    if (!m.seated) {
      m.wantsSeat = false; // leave the line
      this.broadcast();
      return null;
    }
    const p = this.engine.find(memberId);
    if (this.engine.isHandInProgress && p && !p.folded && p.holeCards.length) {
      m.standPending = true; // finish this hand first
      this.addLog(`${m.name} will stand up after this hand`);
      this.broadcast();
      return null;
    }
    this.doStand(m);
    this.afterEngineChange();
    return null;
  }

  private doStand(m: Member): void {
    this.saveStacks([m]);
    const chips = this.engine.find(m.id)?.chips ?? 0;
    const entry = this.ledger.get(this.ledgerKey(m));
    if (entry) entry.leftWith = chips;
    if (this.engine.isHandInProgress) this.leftChips.set(m.id, chips);
    this.engine.removePlayer(m.id);
    m.seated = false;
    m.wantsSeat = false;
    m.standPending = false;
    this.addLog(`${m.name} stood up with $${chips}`);
    this.notice(m, 'leave', `🧍 ${m.name} stood up to watch · has ${money(chips)}`);
    this.seatFromLine();
  }

  /** Stand-ups that were waiting for the hand to finish. */
  private applyPendingStands(): void {
    if (this.engine.isHandInProgress) return;
    for (const m of this.members.values()) if (m.seated && m.standPending) this.doStand(m);
  }

  /** Remember signed-in players' chip counts so they get them back later (even after a restart). */
  private saveStacks(only?: Member[]): void {
    const rows = (only ?? [...this.members.values()])
      .filter(m => m.userId && m.seated)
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
    if (m.seated) {
      this.saveStacks([m]); // chips already in the pot stay there
      const chips = this.engine.find(memberId)?.chips ?? 0;
      const entry = this.ledger.get(this.ledgerKey(m));
      if (this.engine.isHandInProgress) this.leftChips.set(memberId, chips);
      this.members.delete(memberId);
      this.engine.removePlayer(memberId);
      this.addLog(`${m.name} left the table with $${chips}`);
      if (entry) {
        entry.leftWith = chips;
        const diff = chips - entry.buyIn;
        const result = diff > 0 ? `up ${money(diff)} 📈` : diff < 0 ? `down ${money(-diff)} 📉` : 'broke even';
        this.notice(m, 'leave', `🚪 ${m.name} left the table · leaves with ${money(chips)} · bought in ${money(entry.buyIn)} · ${result}`);
      } else {
        this.notice(m, 'leave', `🚪 ${m.name} left the table with ${money(chips)}`);
      }
      this.seatFromLine();
    } else {
      this.members.delete(memberId);
      this.addLog(`${m.name} stopped watching`);
      const entry = this.ledger.get(this.ledgerKey(m));
      if (entry && entry.leftWith !== null) {
        const diff = entry.leftWith - entry.buyIn;
        const result = diff > 0 ? `up ${money(diff)} 📈` : diff < 0 ? `down ${money(-diff)} 📉` : 'broke even';
        this.notice(m, 'leave', `🚪 ${m.name} left · leaves with ${money(entry.leftWith)} · bought in ${money(entry.buyIn)} · ${result}`);
      } else {
        this.notice(m, 'leave', `🚪 ${m.name} stopped watching`);
      }
    }
    this.transport.peerLeft(this.key, memberId);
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
      this.nextHandAt = null;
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

  /** Seconds between hands / seconds to act, changed without resetting the table. */
  setTiming(memberId: string, t: { handDelaySeconds?: number; turnSeconds?: number }): string | null {
    const m = this.members.get(memberId);
    if (!m) return 'Not at this table';
    const next = validateSettings({
      ...this.settings,
      ...(t.handDelaySeconds !== undefined ? { handDelaySeconds: t.handDelaySeconds } : {}),
      ...(t.turnSeconds !== undefined ? { turnSeconds: t.turnSeconds } : {}),
    });
    if (next.handDelaySeconds === this.settings.handDelaySeconds && next.turnSeconds === this.settings.turnSeconds) return null;
    this.settings = next;
    this.addLog(`${m.name} set ${next.handDelaySeconds}s between hands and ${next.turnSeconds}s to act`);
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
    this.nextHandAt = null;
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
    this.ledger.clear();
    for (const x of this.members.values()) {
      if (x.seated) this.ledger.set(this.ledgerKey(x), { name: x.name, buyIn: this.settings.startingChips, leftWith: null });
    }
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

  /** Buy in again (after busting) or top up — any time you're not playing a live hand. */
  rebuy(memberId: string): void {
    const m = this.members.get(memberId);
    if (!m?.seated) return;
    const added = this.engine.buyIn(memberId, this.settings.startingChips);
    if (added > 0) {
      const key = this.ledgerKey(m);
      const entry = this.ledger.get(key) ?? { name: m.name, buyIn: 0, leftWith: null };
      entry.buyIn += added;
      this.ledger.set(key, entry);
      this.notice(m, 'join', `💵 ${m.name} bought in for ${money(added)} · total buy-in ${money(entry.buyIn)}`);
      this.saveStacks([m]);
    }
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
  private notice(m: Member, kind: 'join' | 'leave', text: string): void {
    this.chat.push({ id: ++this.chatId, from: m.id, name: m.name, text, at: Date.now(), system: kind });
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
    this.applyPendingStands();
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

  private get handDelayMs(): number {
    return this.timing.nextHandDelayMs ?? this.settings.handDelaySeconds * 1000;
  }

  private maybeStartNextHand(): void {
    if (this.phase !== 'playing' || this.paused || this.engine.isHandInProgress || this.nextHandTimer) return;
    // After a hand: leave the cards up for the configured pause (with a countdown on screen).
    const delay = this.engine.street === 'showdown' ? this.handDelayMs : Math.min(500, this.handDelayMs);
    this.nextHandAt = this.engine.canStartHand() ? Date.now() + delay : null;
    this.nextHandTimer = setTimeout(() => {
      this.nextHandTimer = undefined;
      this.nextHandAt = null;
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
    this.nextHandAt = null;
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
    this.leftChips.clear();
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

    const reveal = e.board.length === 5 && e.runOutFrom < 0;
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
      board: e.runOutFrom >= 0 ? e.board.slice(0, e.runOutFrom) : [...e.board],
      pots: e.pots.map(p => ({ ...p })),
      winners: e.winners.map(w => ({ ...w })),
      actions: e.log
        .filter(l => l.id >= start.firstLogId && l.kind && l.kind !== 'info')
        .map(l => ({ kind: l.kind!, text: l.text, ...(l.playerId ? { playerId: l.playerId } : {}) })),
      players: start.players.map(sp => {
        const p = e.find(sp.id);
        const endChips = p?.chips ?? this.leftChips.get(sp.id) ?? 0;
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
    const alreadyVisible = e.board.length === 5 && !p.folded && e.runOutFrom < 0;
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
    // Safety net: anyone marked as seated who isn't actually at the table watches instead
    // (so they get the Sit button back rather than being stuck).
    for (const m of this.members.values()) {
      if (m.seated && !this.engine.find(m.id)) {
        m.seated = false;
        m.wantsSeat = false;
        m.standPending = false;
      }
    }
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
      members: [...this.members.values()].map(m => ({
        id: m.id, userId: m.userId, token: m.token, name: m.name, avatar: m.avatar, seated: m.seated, pendingChips: m.pendingChips,
        wantsSeat: m.wantsSeat, standPending: m.standPending,
      })),
      ledger: [...this.ledger.entries()],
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
    r.ledger = new Map(snap.ledger ?? []);
    for (const m of snap.members) {
      const seated = m.seated ?? !!r.engine.find(m.id);
      const member: Member = { ...m, seated, wantsSeat: m.wantsSeat ?? seated, photo: null, socketId: null, media: { mic: false, cam: false } };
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
    const reveal = e.street === 'showdown' && e.board.length === 5 && e.runOutFrom < 0;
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
      nextHandInMs: this.nextHandAt && !this.paused ? Math.max(0, this.nextHandAt - Date.now()) : null,
      runOutFrom: e.runOutFrom,
      spectators: [...this.members.values()].filter(m => !m.seated).map((m): Spectator => ({
        id: m.id, name: m.name, avatar: m.avatar, connected: !!m.socketId, mic: m.media.mic, cam: m.media.cam, waiting: m.wantsSeat,
      })),
      youStandPending: !!this.members.get(viewerId)?.standPending,
      ledger: this.ledgerRows(),
    };
  }

  /** Session money per person, biggest winners first. */
  private ledgerRows(): LedgerRow[] {
    const seatedByKey = new Map<string, Member>();
    for (const m of this.members.values()) if (m.seated) seatedByKey.set(this.ledgerKey(m), m);
    return [...this.ledger.entries()]
      .map(([key, l]) => {
        const m = seatedByKey.get(key);
        const chips = m ? this.engine.find(m.id)?.chips ?? 0 : l.leftWith ?? 0;
        return { name: m?.name ?? l.name, buyIn: l.buyIn, chips, present: !!m };
      })
      .sort((a, b) => (b.chips - b.buyIn) - (a.chips - a.buyIn));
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
    handDelaySeconds: clamp(Math.floor(Number(s?.handDelaySeconds) || 5), 2, 60),
  };
}

/** $1,234 */
export function money(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

export function validTheme(theme: unknown): theme is string {
  return typeof theme === 'string' && (theme === AUTO_THEME || THEMES.some(t => t.id === theme));
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}
