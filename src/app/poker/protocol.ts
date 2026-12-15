/**
 * Messages exchanged between the Angular client and the Node server.
 * Imported by both sides so they stay in sync.
 */
import { Card, EventKind, LegalActions, LogEntry, Player, PlayerAction, Pot, Street, Winner } from './models';

export interface RoomSettings {
  smallBlind: number;
  bigBlind: number;
  startingChips: number;
  /** Seconds a player has to act before auto check/fold. */
  turnSeconds: number;
  /** Table theme id (see themes.ts), or "auto" to follow holidays. */
  theme: string;
  /** Pause between hands (seconds), so everyone can see how the last hand ended. */
  handDelaySeconds: number;
}

/** Someone at the table without a seat (the 10 seats are taken): watches, chats, shows video. */
export interface Spectator {
  id: string;
  name: string;
  avatar: string;
  connected: boolean;
  mic: boolean;
  cam: boolean;
  /** Wants a seat (in line) rather than just watching. */
  waiting: boolean;
}

/** One player's money for the current session (what they bought in for vs. what they have). */
export interface LedgerRow {
  name: string;
  /** Everything put in this session: first buy-in plus rebuys. */
  buyIn: number;
  /** Chips now (or what they left with). */
  chips: number;
  /** Still at the table. */
  present: boolean;
}

export interface ChatMessage {
  id: number;
  from: string;
  name: string;
  text: string;
  at: number;
  /** Set for automatic "joined / left the table" notices (from = that player's id). */
  system?: 'join' | 'leave';
}

/** A seat as seen by one particular viewer (other players' cards hidden until showdown). */
export interface PublicPlayer extends Omit<Player, 'holeCards'> {
  holeCards: (Card | null)[];
  connected: boolean;
  mic: boolean;
  cam: boolean;
}

export interface TableView {
  /** Room code (e.g. "K7QX2M") or permanent room name (e.g. "AllInAmigos"). */
  roomId: string;
  /** True for a permanent, PIN-protected room reachable at /<roomId>. */
  named: boolean;
  /** Current play session (a new one starts when the table is reset). */
  sessionId: string;
  /** Players who chose to show their cards after the hand ended. */
  shownIds: string[];
  youId: string;
  hostId: string;
  phase: 'lobby' | 'playing';
  /** Any player can pause; while paused nobody can act and the clock is frozen. */
  paused: boolean;
  pausedBy: string | null;
  maxPlayers: number;
  settings: RoomSettings;
  players: PublicPlayer[];
  board: Card[];
  street: Street;
  dealerIndex: number;
  smallBlindIndex: number;
  bigBlindIndex: number;
  currentPlayerId: string | null;
  collectedPot: number;
  totalPot: number;
  pots: Pot[];
  winners: Winner[];
  handNumber: number;
  log: LogEntry[];
  chat: ChatMessage[];
  /** Milliseconds left for the current player to act (null when nobody is on the clock). */
  turnRemainingMs: number | null;
  /** Your legal actions, when it is your turn. */
  legal: LegalActions | null;
  /** Milliseconds until the next hand is dealt (null when no deal is scheduled). */
  nextHandInMs: number | null;
  /** When everyone folded, board cards from this index on were dealt only to show (-1 otherwise). */
  runOutFrom: number;
  /** People without a seat (watching or in line), in join order. */
  spectators: Spectator[];
  /** You asked to stand up and will after this hand. */
  youStandPending: boolean;
  /** Buy-ins and current balances this session. */
  ledger: LedgerRow[];
}

export interface JoinRequest {
  roomId: string;
  name: string;
  avatar: string;
  /** Small data-URL profile picture (optional). */
  photo?: string | null;
  /** PIN for permanent rooms. */
  pin?: string;
  /** Reconnect token from a previous session in this room. */
  token?: string;
  /** Come in without taking a seat. */
  watch?: boolean;
}

export interface CreateRequest {
  name: string;
  avatar: string;
  photo?: string | null;
  /** Optional permanent room name (letters, numbers, - and _), e.g. "AllInAmigos". Requires a PIN. */
  roomName?: string;
  pin?: string;
  settings: RoomSettings;
}

export type JoinResponse =
  | { ok: true; roomId: string; named: boolean; playerId: string; token: string; peers: string[] }
  | { ok: false; error: string; needsPin?: boolean };

// ------------------------------------------------------------- hand history

/** One play session at a table (a new session starts when the table is reset). */
export interface SessionSummary {
  id: string;
  roomKey: string;
  roomName: string;
  startedAt: number;
  endedAt: number | null;
  handCount: number;
}

export interface StoredHandPlayer {
  id: string;
  /** Account id, for signed-in players (links hands to a profile across devices and rooms). */
  userId?: string;
  name: string;
  seat: number;
  startChips: number;
  endChips: number;
  net: number;
  /** Hole cards. In history views, null for other players' cards they never showed. */
  cards: (Card | null)[];
  folded: boolean;
  /** Cards were shown at showdown. */
  showed: boolean;
  handName: string | null;
}

/** A completed hand, saved on the server at the end of every hand. */
export interface StoredHand {
  id: string;
  sessionId: string;
  roomKey: string;
  roomName: string;
  handNumber: number;
  startedAt: number;
  endedAt: number;
  smallBlind: number;
  bigBlind: number;
  players: StoredHandPlayer[];
  board: Card[];
  pots: Pot[];
  winners: Winner[];
  actions: { kind: EventKind; text: string; playerId?: string }[];
}

export interface HistoryResponse {
  sessions: SessionSummary[];
  sessionId: string | null;
  hands: StoredHand[];
  /** Your player id in this room, to highlight your hands. */
  youId: string;
}

export interface RtcSignal {
  /** Peer id (player id) of the other side. */
  peer: string;
  data:
    | { kind: 'offer' | 'answer'; sdp: string; restart?: boolean }
    | { kind: 'ice'; candidate: IceCandidate };
}

/** Same shape as the browser's RTCIceCandidateInit (redeclared so the server needs no DOM types). */
export interface IceCandidate {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface ProfileUpdate {
  name?: string;
  avatar?: string;
  /** Data URL, or null to remove the photo. Omit to leave unchanged. */
  photo?: string | null;
}

/** A signed-in player's account, as sent to that player. */
export interface Account {
  id: string;
  username: string;
  displayName: string;
  avatar: string;
  photo: string | null;
  /** Table to return to after logging in (if it still exists). */
  lastRoom: { roomId: string; named: boolean } | null;
}

/** A permanent room in your "My rooms" list. */
export interface MyRoom {
  roomId: string;
  /** When you last joined it (ms). */
  lastAt: number;
  /** People connected right now. */
  online: number;
  players: string[];
  playing: boolean;
  paused: boolean;
}

export interface DeviceInfo {
  id: string;
  device: string;
  createdAt: number;
  lastUsedAt: number;
  current: boolean;
}

export type AuthResponse = { ok: true; account: Account; token: string } | { ok: false; error: string };

export interface MediaState {
  mic: boolean;
  cam: boolean;
}

/** Client → server */
export interface ClientEvents {
  'room:create': (req: CreateRequest, ack: (res: JoinResponse) => void) => void;
  'room:join': (req: JoinRequest, ack: (res: JoinResponse) => void) => void;
  'room:leave': () => void;
  'game:start': () => void;
  'game:act': (action: PlayerAction) => void;
  'game:rebuy': () => void;
  /** After the hand is over: reveal your hole cards to the table. */
  'game:show': () => void;
  /** Any player: abort the current hand, reset every stack (optionally new blinds/buy-in) and return to the lobby. */
  'admin:reset': (settings: Partial<RoomSettings>) => void;
  /** Anyone: pause (true) or resume (false). */
  'admin:pause': (paused: boolean) => void;
  /** Anyone: change the table theme for everyone ("auto" or a theme id). */
  'admin:theme': (theme: string) => void;
  /** Take a seat (or get in line) / give up your seat but stay and watch. */
  'seat:sit': (chair?: number) => void;
  'seat:stand': () => void;
  /** Anyone: change timing without resetting (seconds between hands, seconds to act). */
  'admin:timing': (timing: { handDelaySeconds?: number; turnSeconds?: number }) => void;
  'profile:update': (profile: ProfileUpdate) => void;
  /** Members of a permanent room: set a new PIN. */
  'room:change-pin': (pin: string, ack: (res: { ok: boolean; error?: string }) => void) => void;
  /** Members of a permanent room: delete it (everyone is sent back to the lobby). */
  'room:delete': (ack: (res: { ok: boolean; error?: string }) => void) => void;
  /** Site owner (ADMIN_KEY): delete any permanent room, e.g. when its PIN was forgotten. */
  'owner:delete-room': (req: { name: string; adminKey: string }, ack: (res: { ok: boolean; error?: string }) => void) => void;
  /** Accounts */
  'auth:register': (
    req: { username: string; password: string; displayName?: string; avatar?: string; photo?: string | null },
    ack: (res: AuthResponse) => void,
  ) => void;
  'auth:login': (req: { username: string; password: string }, ack: (res: AuthResponse) => void) => void;
  /** Stay logged in: send the saved token after (re)connecting. */
  'auth:resume': (token: string, ack: (res: { ok: true; account: Account } | { ok: false; error: string }) => void) => void;
  'auth:logout': () => void;
  /** Signed-in devices for your account. */
  'auth:devices': (ack: (res: { devices: DeviceInfo[] } | { error: string }) => void) => void;
  /** Sign out every other device (this one stays signed in). */
  'auth:logout-others': (ack: (res: { ok: boolean }) => void) => void;
  'auth:profile': (p: ProfileUpdate, ack: (res: { ok: true; account: Account } | { ok: false; error: string }) => void) => void;
  /** Permanent rooms you've joined, with who's there right now. */
  'auth:my-rooms': (ack: (res: { rooms: MyRoom[] } | { error: string }) => void) => void;
  /** Remove a room from your "My rooms" list. */
  'auth:forget-room': (roomId: string, ack: (res: { ok: boolean }) => void) => void;
  /** Your hands across all rooms (signed-in players). */
  'auth:my-hands': (ack: (res: { hands: StoredHand[]; youId: string } | { error: string }) => void) => void;
  /** Saved hands for a session of this room (default: the current session). */
  'history:get': (req: { sessionId?: string }, ack: (res: HistoryResponse | { error: string }) => void) => void;
  'chat:send': (text: string) => void;
  'media:state': (state: MediaState) => void;
  'rtc:signal': (signal: RtcSignal) => void;
}

/** Server → client */
export interface ServerEvents {
  'room:state': (view: TableView) => void;
  /** Profile photos by player id (sent on join/leave/photo change, not with every state update). */
  'room:photos': (photos: Record<string, string>) => void;
  'room:error': (message: string) => void;
  'rtc:signal': (signal: RtcSignal) => void;
  'rtc:peer-left': (peerId: string) => void;
  /** The room was deleted; go back to the lobby. */
  'room:closed': (reason: string) => void;
}
