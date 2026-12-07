/**
 * Messages exchanged between the Angular client and the Node server.
 * Imported by both sides so they stay in sync.
 */
import { Card, LegalActions, LogEntry, Player, PlayerAction, Pot, Street, Winner } from './models';

export interface RoomSettings {
  smallBlind: number;
  bigBlind: number;
  startingChips: number;
  /** Seconds a player has to act before auto check/fold. */
  turnSeconds: number;
}

export interface ChatMessage {
  id: number;
  from: string;
  name: string;
  text: string;
  at: number;
}

/** A seat as seen by one particular viewer (other players' cards hidden until showdown). */
export interface PublicPlayer extends Omit<Player, 'holeCards'> {
  holeCards: (Card | null)[];
  connected: boolean;
  mic: boolean;
  cam: boolean;
}

export interface TableView {
  roomId: string;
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
}

export interface JoinRequest {
  roomId: string;
  name: string;
  avatar: string;
  /** Small data-URL profile picture (optional). */
  photo?: string | null;
  /** Reconnect token from a previous session in this room. */
  token?: string;
}

export interface CreateRequest {
  name: string;
  avatar: string;
  photo?: string | null;
  settings: RoomSettings;
}

export type JoinResponse =
  | { ok: true; roomId: string; playerId: string; token: string; peers: string[] }
  | { ok: false; error: string };

export interface RtcSignal {
  /** Peer id (player id) of the other side. */
  peer: string;
  data:
    | { kind: 'offer' | 'answer'; sdp: string }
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
  /** Any player: abort the current hand, reset every stack (optionally new blinds/buy-in) and return to the lobby. */
  'admin:reset': (settings: Partial<RoomSettings>) => void;
  /** Anyone: pause (true) or resume (false). */
  'admin:pause': (paused: boolean) => void;
  'profile:update': (profile: ProfileUpdate) => void;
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
}
