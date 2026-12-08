import { Card, Rank, Suit } from './models';

const SUITS: Suit[] = ['h', 'd', 'c', 's'];
const RANKS: Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

/**
 * A standard 52-card deck, freshly shuffled for every hand.
 *
 * Randomness: a full Fisher–Yates shuffle driven by the operating system's cryptographically
 * secure random number generator (Web Crypto `getRandomValues`), with rejection sampling so
 * every one of the 52! orderings is equally likely. There is no other logic: no seeding,
 * no weighting, no "fairness" adjustments, no knowledge of players or previous hands.
 * Cards are then dealt one at a time off the top, like a real dealer.
 */
export class Deck {
  private cards: Card[] = [];

  constructor() {
    this.reset();
  }

  /** New 52-card deck, shuffled. */
  reset(): void {
    this.cards = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        this.cards.push({ rank, suit });
      }
    }
    this.shuffle();
  }

  private shuffle(): void {
    for (let i = this.cards.length - 1; i > 0; i--) {
      const j = secureRandomInt(i + 1);
      [this.cards[i], this.cards[j]] = [this.cards[j], this.cards[i]];
    }
  }

  /** Take the top card. */
  deal(): Card {
    const card = this.cards.pop();
    if (!card) throw new Error('Deck is empty');
    return card;
  }

  get remaining(): number {
    return this.cards.length;
  }

  /** Remaining cards in order (top of the deck last), for saving a game in progress. */
  snapshot(): Card[] {
    return this.cards.map(c => ({ ...c }));
  }

  /** Put back a saved deck exactly as it was — no reshuffle. */
  restore(cards: Card[]): void {
    this.cards = cards.map(c => ({ ...c }));
  }
}

const RANDOM_BUFFER = new Uint32Array(64);
let bufferPos = RANDOM_BUFFER.length;

function nextUint32(): number {
  if (bufferPos >= RANDOM_BUFFER.length) {
    const c = (globalThis as { crypto?: Crypto }).crypto;
    if (!c?.getRandomValues) throw new Error('A cryptographically secure random generator is required');
    c.getRandomValues(RANDOM_BUFFER);
    bufferPos = 0;
  }
  return RANDOM_BUFFER[bufferPos++];
}

/** Uniform integer in [0, max) with no modulo bias. */
export function secureRandomInt(max: number): number {
  if (max <= 0 || max > 2 ** 32) throw new RangeError('max out of range');
  // Reject values from the incomplete last block so every result is equally likely.
  const limit = 2 ** 32 - (2 ** 32 % max);
  let x: number;
  do {
    x = nextUint32();
  } while (x >= limit);
  return x % max;
}

export function rankLabel(rank: Rank): string {
  switch (rank) {
    case 14: return 'A';
    case 13: return 'K';
    case 12: return 'Q';
    case 11: return 'J';
    case 10: return '10';
    default: return String(rank);
  }
}

export function suitSymbol(suit: Suit): string {
  return { h: '♥', d: '♦', c: '♣', s: '♠' }[suit];
}

export function cardToString(card: Card): string {
  return rankLabel(card.rank) + suitSymbol(card.suit);
}
