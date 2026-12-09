export type Suit = 'h' | 'd' | 'c' | 's';
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;

export interface Card {
  rank: Rank;
  suit: Suit;
}

export type Street = 'waiting' | 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';

export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';

export interface PlayerAction {
  type: ActionType;
  /** For bet/raise: the TOTAL amount the player wants committed this street. */
  amount?: number;
}

export interface Player {
  id: string;
  name: string;
  avatar: string;
  seat: number;
  chips: number;
  holeCards: Card[];
  /** Chips committed in the current betting round. */
  bet: number;
  /** Chips committed over the whole hand (used for side pots). */
  totalCommitted: number;
  folded: boolean;
  allIn: boolean;
  /** True when the player has acted since the last full raise. */
  hasActed: boolean;
  sittingOut: boolean;
  lastAction?: string;
}

export interface Pot {
  amount: number;
  eligible: string[]; // player ids
}

export interface Winner {
  playerId: string;
  amount: number;
  handName: string;
  bestCards: Card[];
}

export interface LegalActions {
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  callAmount: number;
  canBet: boolean;
  canRaise: boolean;
  /** Minimum TOTAL street commitment for a bet/raise. */
  minRaiseTo: number;
  /** Maximum TOTAL street commitment (all-in). */
  maxRaiseTo: number;
}

export interface GameConfig {
  smallBlind: number;
  bigBlind: number;
  startingChips: number;
}

/** Structured tag on a log entry so clients can play sounds / animations without parsing text. */
export type EventKind =
  | 'deal' | 'blind' | 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'reraise' | 'allin'
  | 'flop' | 'turn' | 'river' | 'show' | 'win' | 'info';

export interface LogEntry {
  id: number;
  text: string;
  kind?: EventKind;
  playerId?: string;
  /** When it happened (ms). */
  at?: number;
}
