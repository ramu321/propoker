// Statistical checks that shuffling/dealing is uniform. Run: npx tsx test/randomness.test.ts
import assert from 'node:assert/strict';
import { Deck, secureRandomInt } from '../src/app/poker/deck';
import { PokerEngine } from '../src/app/poker/poker-engine';

/** Chi-square statistic for observed counts vs. a uniform expectation. */
function chiSquare(counts: number[]): number {
  const total = counts.reduce((a, b) => a + b, 0);
  const expected = total / counts.length;
  return counts.reduce((s, c) => s + (c - expected) ** 2 / expected, 0);
}
/** Rough upper critical value at p≈0.000003 (Wilson–Hilferty) — strict enough that a fair shuffle never flakes the build, loose bias still fails. */
function critical(df: number, z = 4.5): number {
  return df * (1 - 2 / (9 * df) + z * Math.sqrt(2 / (9 * df))) ** 3;
}

// 1) secureRandomInt is uniform for awkward ranges (would expose modulo bias).
for (const max of [3, 7, 52]) {
  const counts = new Array(max).fill(0);
  for (let i = 0; i < 200_000; i++) counts[secureRandomInt(max)]++;
  assert.ok(chiSquare(counts) < critical(max - 1), `secureRandomInt(${max}) uniform`);
}
console.log('✓ secureRandomInt uniform');

// 2) Every card is equally likely to land in every deck position.
{
  const N = 60_000;
  const posCounts = Array.from({ length: 52 }, () => new Array(52).fill(0)); // [card][position]
  const id = (r: number, s: string) => (r - 2) * 4 + 'hdcs'.indexOf(s);
  for (let n = 0; n < N; n++) {
    const d = new Deck();
    for (let pos = 0; pos < 52; pos++) {
      const c = d.deal();
      posCounts[id(c.rank, c.suit)][pos]++;
    }
  }
  let worst = 0;
  for (const row of posCounts) worst = Math.max(worst, chiSquare(row));
  // 52 tests: use a stricter threshold so one random outlier doesn't flake.
  assert.ok(worst < critical(51, 4.75), `card/position uniform (worst χ²=${worst.toFixed(1)})`);
  console.log(`✓ card positions uniform over ${N.toLocaleString()} decks (worst χ² ${worst.toFixed(1)})`);
}

// 3) Real dealing through the engine: each seat gets each card equally often,
//    and pocket pairs appear at the true rate (3/51 ≈ 5.88%).
{
  const e = new PokerEngine({ smallBlind: 1, bigBlind: 2, startingChips: 1_000_000 });
  for (let i = 0; i < 6; i++) e.addPlayer({ id: 'p' + i, name: 'P' + i, avatar: '' });
  const seatCard = Array.from({ length: 6 }, () => new Array(52).fill(0));
  let pairs = 0, hands = 0;
  const id = (r: number, s: string) => (r - 2) * 4 + 'hdcs'.indexOf(s);
  for (let h = 0; h < 20_000; h++) {
    e.startHand();
    for (const p of e.players) {
      for (const c of p.holeCards) seatCard[p.seat][id(c.rank, c.suit)]++;
      if (p.holeCards[0].rank === p.holeCards[1].rank) pairs++;
      hands++;
    }
    while (e.isHandInProgress) e.act(e.currentPlayer!.id, { type: 'fold' });
  }
  for (const row of seatCard) assert.ok(chiSquare(row) < critical(51, 4.75), 'seat/card uniform');
  const rate = pairs / hands;
  assert.ok(Math.abs(rate - 3 / 51) < 0.004, `pocket pair rate ${(rate * 100).toFixed(2)}%`);
  console.log(`✓ engine deal uniform; pocket pairs ${(rate * 100).toFixed(2)}% (expected 5.88%)`);
}
