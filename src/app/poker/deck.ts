import { Card, Rank, Suit } from './models';

const SUITS: Suit[] = ['h', 'd', 'c', 's'];
const RANKS: Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

export class Deck {
  private cards: Card[] = [];

  constructor() {
    this.reset();
  }

  reset(): void {
    this.cards = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        this.cards.push({ rank, suit });
      }
    }
    this.shuffle();
  }

  /** Fisher–Yates shuffle using crypto randomness when available. */
  private shuffle(): void {
    for (let i = this.cards.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [this.cards[i], this.cards[j]] = [this.cards[j], this.cards[i]];
    }
  }

  deal(): Card {
    const card = this.cards.pop();
    if (!card) throw new Error('Deck is empty');
    return card;
  }

  get remaining(): number {
    return this.cards.length;
  }
}

function randomInt(max: number): number {
  const c = (globalThis as any).crypto;
  if (c?.getRandomValues) {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0] % max;
  }
  return Math.floor(Math.random() * max);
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
