import { Card } from './models';

export enum HandCategory {
  HighCard = 0,
  OnePair,
  TwoPair,
  ThreeOfAKind,
  Straight,
  Flush,
  FullHouse,
  FourOfAKind,
  StraightFlush,
}

export const HAND_NAMES: Record<HandCategory, string> = {
  [HandCategory.HighCard]: 'High Card',
  [HandCategory.OnePair]: 'One Pair',
  [HandCategory.TwoPair]: 'Two Pair',
  [HandCategory.ThreeOfAKind]: 'Three of a Kind',
  [HandCategory.Straight]: 'Straight',
  [HandCategory.Flush]: 'Flush',
  [HandCategory.FullHouse]: 'Full House',
  [HandCategory.FourOfAKind]: 'Four of a Kind',
  [HandCategory.StraightFlush]: 'Straight Flush',
};

export interface HandResult {
  category: HandCategory;
  name: string;
  /** Comparable score — higher is better. */
  score: number;
  cards: Card[];
}

/** Evaluate a 5-card hand into a single comparable number (allocation-light for speed). */
function evaluateFive(cards: Card[]): { category: HandCategory; score: number } {
  const counts = new Array<number>(15).fill(0);
  let flush = true;
  for (let i = 0; i < 5; i++) {
    counts[cards[i].rank]++;
    if (cards[i].suit !== cards[0].suit) flush = false;
  }

  // Ranks ordered by (count desc, rank desc) and plain ranks desc.
  const ordered: number[] = [];
  const ranks: number[] = [];
  for (let n = 4; n >= 1; n--) {
    for (let r = 14; r >= 2; r--) if (counts[r] === n) ordered.push(r);
  }
  for (let r = 14; r >= 2; r--) for (let k = 0; k < counts[r]; k++) ranks.push(r);

  let straightHigh = 0;
  if (ordered.length === 5) {
    if (ranks[0] - ranks[4] === 4) straightHigh = ranks[0];
    else if (ranks[0] === 14 && ranks[1] === 5) straightHigh = 5; // wheel
  }
  const top = counts[ordered[0]];
  const second = ordered.length > 1 ? counts[ordered[1]] : 0;

  let category: HandCategory;
  let tiebreak: number[];
  if (straightHigh && flush) { category = HandCategory.StraightFlush; tiebreak = [straightHigh]; }
  else if (top === 4) { category = HandCategory.FourOfAKind; tiebreak = ordered; }
  else if (top === 3 && second === 2) { category = HandCategory.FullHouse; tiebreak = ordered; }
  else if (flush) { category = HandCategory.Flush; tiebreak = ranks; }
  else if (straightHigh) { category = HandCategory.Straight; tiebreak = [straightHigh]; }
  else if (top === 3) { category = HandCategory.ThreeOfAKind; tiebreak = ordered; }
  else if (top === 2 && second === 2) { category = HandCategory.TwoPair; tiebreak = ordered; }
  else if (top === 2) { category = HandCategory.OnePair; tiebreak = ordered; }
  else { category = HandCategory.HighCard; tiebreak = ranks; }

  // Encode category + up to 5 tiebreak ranks in base 15
  let score: number = category;
  for (let i = 0; i < 5; i++) score = score * 15 + (tiebreak[i] ?? 0);
  return { category, score };
}

const comboCache = new Map<number, number[][]>();
function indexCombos(n: number): number[][] {
  let cached = comboCache.get(n);
  if (cached) return cached;
  cached = [];
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) cached.push([a, b, c, d, e]);
  comboCache.set(n, cached);
  return cached;
}

/** Best 5-card hand out of 5–7 cards. */
export function evaluateHand(cards: Card[]): HandResult {
  if (cards.length < 5) throw new Error('Need at least 5 cards');
  let bestScore = -1;
  let bestCat = HandCategory.HighCard;
  let bestIdx: number[] = [];
  const five: Card[] = new Array(5);
  for (const idx of indexCombos(cards.length)) {
    for (let i = 0; i < 5; i++) five[i] = cards[idx[i]];
    const { category, score } = evaluateFive(five);
    if (score > bestScore) { bestScore = score; bestCat = category; bestIdx = idx; }
  }
  return { category: bestCat, score: bestScore, name: HAND_NAMES[bestCat], cards: bestIdx.map(i => cards[i]) };
}

// ---------------------------------------------------------------------------
// Plain-English description of a hand ("Two Pair, Kings and 7s"), for the hand helper.

const RANK_NAMES: Record<number, [string, string]> = {
  14: ['Ace', 'Aces'], 13: ['King', 'Kings'], 12: ['Queen', 'Queens'], 11: ['Jack', 'Jacks'],
  10: ['10', '10s'], 9: ['9', '9s'], 8: ['8', '8s'], 7: ['7', '7s'], 6: ['6', '6s'],
  5: ['5', '5s'], 4: ['4', '4s'], 3: ['3', '3s'], 2: ['2', '2s'],
};
const one = (r: number) => RANK_NAMES[r][0];
const many = (r: number) => RANK_NAMES[r][1];

export interface HandDescription {
  /** Category, e.g. "Two Pair". */
  name: string;
  /** Detail, e.g. "Kings and 7s". */
  detail: string;
  /** The cards that make the hand (best five, or both hole cards preflop). */
  cards: Card[];
}

/** Describe your best hand from 2 (preflop) to 7 cards. */
export function describeHand(cards: Card[]): HandDescription | null {
  if (cards.length < 2) return null;
  if (cards.length < 5) {
    const counts = new Map<number, number>();
    cards.forEach(c => counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1));
    const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    const high = Math.max(...cards.map(c => c.rank));
    if (groups[0][1] === 3) return { name: 'Three of a Kind', detail: many(groups[0][0]), cards };
    if (groups[0][1] === 2 && groups[1]?.[1] === 2) {
      return { name: 'Two Pair', detail: `${many(groups[0][0])} and ${many(groups[1][0])}`, cards };
    }
    if (groups[0][1] === 2) {
      return { name: cards.length === 2 ? 'Pocket Pair' : 'One Pair', detail: many(groups[0][0]), cards };
    }
    const suited = cards.length === 2 && cards[0].suit === cards[1].suit;
    return { name: 'High Card', detail: `${one(high)}${suited ? ' (suited)' : ''}`, cards };
  }

  const best = evaluateHand(cards);
  const five = best.cards;
  const counts = new Map<number, number>();
  five.forEach(c => counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1));
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]).map(g => g[0]);
  const ranks = five.map(c => c.rank).sort((a, b) => b - a);
  const straightHigh = ranks[0] === 14 && ranks[1] === 5 ? 5 : ranks[0];

  switch (best.category) {
    case HandCategory.StraightFlush:
      return straightHigh === 14
        ? { name: 'Royal Flush', detail: 'Ace high', cards: five }
        : { name: 'Straight Flush', detail: `${one(straightHigh)} high`, cards: five };
    case HandCategory.FourOfAKind: return { name: 'Four of a Kind', detail: many(groups[0]), cards: five };
    case HandCategory.FullHouse: return { name: 'Full House', detail: `${many(groups[0])} full of ${many(groups[1])}`, cards: five };
    case HandCategory.Flush: return { name: 'Flush', detail: `${one(ranks[0])} high`, cards: five };
    case HandCategory.Straight: return { name: 'Straight', detail: `${one(straightHigh)} high`, cards: five };
    case HandCategory.ThreeOfAKind: return { name: 'Three of a Kind', detail: many(groups[0]), cards: five };
    case HandCategory.TwoPair: return { name: 'Two Pair', detail: `${many(groups[0])} and ${many(groups[1])}`, cards: five };
    case HandCategory.OnePair: return { name: 'One Pair', detail: many(groups[0]), cards: five };
    default: return { name: 'High Card', detail: one(ranks[0]), cards: five };
  }
}
