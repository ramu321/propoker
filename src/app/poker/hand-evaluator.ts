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
