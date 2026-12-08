// Run with: npx tsx test/engine.test.ts
import assert from 'node:assert/strict';
import { describeHand, evaluateHand, HandCategory } from '../src/app/poker/hand-evaluator';
import { holidayThemeFor, resolveTheme } from '../src/app/poker/themes';
import { PokerEngine } from '../src/app/poker/poker-engine';
import { Card, PlayerAction } from '../src/app/poker/models';

function randomAction(e: PokerEngine, id: string): PlayerAction {
  const l = e.getLegalActions(id)!;
  const r = Math.random();
  if (r < 0.15) return { type: 'fold' };
  if (r < 0.22 && (l.canBet || l.canRaise)) return { type: 'allin' };
  if (r < 0.4 && (l.canBet || l.canRaise)) return { type: l.canBet ? 'bet' : 'raise', amount: l.minRaiseTo + Math.floor(Math.random() * 50) };
  return l.canCheck ? { type: 'check' } : { type: 'call' };
}

const c = (s: string): Card => {
  const map: Record<string, number> = { A: 14, K: 13, Q: 12, J: 11, T: 10 };
  const r = s.slice(0, -1);
  return { rank: (map[r] ?? Number(r)) as Card['rank'], suit: s.slice(-1) as Card['suit'] };
};
const hand = (s: string) => evaluateHand(s.split(' ').map(c));

// ---- evaluator
assert.equal(hand('Ah Kh Qh Jh Th 2c 3d').category, HandCategory.StraightFlush);
assert.equal(hand('Ah 2d 3c 4s 5h 9c Kd').category, HandCategory.Straight);
assert.equal(hand('9h 9d 9c 4s 4h 2c Kd').category, HandCategory.FullHouse);
assert.equal(hand('2h 7h 9h Jh Kh 2c 2d').category, HandCategory.Flush);
assert.equal(hand('Ah Ad Kc Ks 2h 2c 7d').category, HandCategory.TwoPair);
assert.ok(hand('Ah Ad Kc 7s 2h').score > hand('Kh Kd Ac 7s 2h').score, 'AA beats KK');
assert.ok(hand('Ah Ad Kc 7s 2h').score > hand('Ah Ad Qc 7s 2h').score, 'kicker');
assert.ok(hand('6h 2d 3c 4s 5h').score > hand('Ah 2d 3c 4s 5h').score, '6-high straight beats wheel');
assert.equal(hand('Ah Kd Qc Js 9h').score, hand('As Kc Qd Jh 9s').score, 'split');
console.log('✓ evaluator');

// ---- side pots
{
  const e = new PokerEngine({ smallBlind: 5, bigBlind: 10, startingChips: 1000 });
  e.addPlayer({ id: 'a', name: 'A', avatar: '' }, 100);
  e.addPlayer({ id: 'b', name: 'B', avatar: '' }, 300);
  e.addPlayer({ id: 'c', name: 'C', avatar: '' }, 1000);
  e.startHand();
  // Dealer = A (seat 0), SB = B, BB = C, A acts first.
  e.act('a', { type: 'allin' });
  e.act('b', { type: 'allin' });
  e.act('c', { type: 'call' });
  assert.equal(e.street, 'showdown');
  assert.deepEqual(e.pots.map(p => [p.amount, p.eligible.length]), [[300, 3], [400, 2]]);
  assert.equal(e.players.reduce((s, p) => s + p.chips, 0), 1400, 'chips conserved');
  console.log('✓ side pots');
}

// ---- uncalled bet & fold-out
{
  const e = new PokerEngine({ smallBlind: 5, bigBlind: 10, startingChips: 200 });
  e.addPlayer({ id: 'a', name: 'A', avatar: '' });
  e.addPlayer({ id: 'b', name: 'B', avatar: '' });
  e.startHand(); // heads-up: A dealer/SB acts first
  assert.equal(e.currentPlayer!.id, 'a');
  e.act('a', { type: 'raise', amount: 30 });
  e.act('b', { type: 'fold' });
  assert.equal(e.find('a')!.chips, 210);
  assert.equal(e.find('b')!.chips, 190);
  console.log('✓ heads-up fold');
}

// ---- min raise validation & BB option
{
  const e = new PokerEngine({ smallBlind: 5, bigBlind: 10, startingChips: 500 });
  ['a', 'b', 'c'].forEach(id => e.addPlayer({ id, name: id, avatar: '' }));
  e.startHand();
  assert.throws(() => e.act('a', { type: 'raise', amount: 15 }));
  e.act('a', { type: 'call' });
  e.act('b', { type: 'call' });
  assert.equal(e.street, 'preflop', 'BB still has option');
  assert.ok(e.getLegalActions('c')!.canCheck);
  e.act('c', { type: 'check' });
  assert.equal(e.street, 'flop');
  assert.equal(e.board.length, 3);
  console.log('✓ BB option');
}

// ---- random simulation: chip conservation over many hands
{
  const e = new PokerEngine({ smallBlind: 10, bigBlind: 20, startingChips: 1000 });
  for (let i = 0; i < 6; i++) e.addPlayer({ id: 'p' + i, name: 'P' + i, avatar: '' });
  let hands = 0;
  let rebuys = 0;
  while (hands < 3000) {
    if (!e.canStartHand()) e.players.forEach(p => { if (p.chips === 0) { e.rebuy(p.id); rebuys++; } });
    e.startHand();
    let guard = 0;
    while (e.isHandInProgress) {
      const p = e.currentPlayer!;
      e.act(p.id, randomAction(e, p.id));
      if (++guard > 200) throw new Error('infinite loop');
    }
    const total = e.players.reduce((s, p) => s + p.chips, 0);
    assert.equal(total, 6000 + rebuys * 1000, `chips conserved on hand ${hands}`);
    assert.ok(e.players.every(p => p.chips >= 0));
    hands++;
  }
  console.log(`✓ simulated ${hands} random hands`);
}

// ---- plain-English hand descriptions
{
  const d = (s: string) => {
    const r = describeHand(s.split(' ').map(c));
    return r && `${r.name}: ${r.detail}`;
  };
  assert.equal(d('Ah Kh'), 'High Card: Ace (suited)');
  assert.equal(d('8h 8d'), 'Pocket Pair: 8s');
  assert.equal(d('Kh 7d Kc 7s 2h'), 'Two Pair: Kings and 7s');
  assert.equal(d('9h 9d 9c 4s 4h 2c Kd'), 'Full House: 9s full of 4s');
  assert.equal(d('Ah 2d 3c 4s 5h 9c Kd'), 'Straight: 5 high');
  assert.equal(d('Ah Kh Qh Jh Th 2c 3d'), 'Royal Flush: Ace high');
  assert.equal(d('2h 7h 9h Jh Kh 2c 2d'), 'Flush: King high');
  assert.equal(d('Qh Qd Qc 4s 9h'), 'Three of a Kind: Queens');
  assert.equal(d('Ah 9d 7c 4s 2h'), 'High Card: Ace');
  console.log('✓ hand descriptions');
}

// ---- holiday themes by date
{
  const on = (y: number, m: number, d: number) => holidayThemeFor(new Date(y, m - 1, d));
  assert.equal(on(2026, 12, 24), 'christmas');
  assert.equal(on(2026, 12, 31), 'newyear');
  assert.equal(on(2027, 1, 1), 'newyear');
  assert.equal(on(2026, 11, 8), 'diwali');
  assert.equal(on(2026, 11, 26), 'thanksgiving'); // 4th Thursday of Nov 2026
  assert.equal(on(2027, 10, 30), 'diwali', 'Diwali (Oct 29, 2027) wins over Halloween');
  assert.equal(on(2027, 10, 31), 'halloween');
  assert.equal(on(2027, 2, 14), 'valentine');
  assert.equal(on(2027, 2, 6), 'lunarnewyear');
  assert.equal(on(2027, 3, 22), 'holi');
  assert.equal(on(2027, 3, 17), 'stpatrick');
  assert.equal(on(2027, 3, 28), 'easter');
  assert.equal(on(2027, 7, 4), 'july4');
  assert.equal(on(2026, 12, 6), 'hanukkah');
  assert.equal(on(2027, 6, 10), null);
  assert.equal(resolveTheme('auto', new Date(2027, 5, 10)).id, 'classic');
  assert.equal(resolveTheme('midnight').id, 'midnight');
  console.log('✓ holiday themes by date');
}

// ---- save mid-hand and continue identically
{
  const run = (restoreAt: number | null) => {
    const e0 = new PokerEngine({ smallBlind: 1, bigBlind: 2, startingChips: 200 });
    ['a', 'b', 'c', 'd'].forEach(id => e0.addPlayer({ id, name: id.toUpperCase(), avatar: '' }));
    e0.startHand();
    return e0;
  };
  const e = run(null);
  const script: PlayerAction[] = [{ type: 'call' }, { type: 'raise', amount: 10 }, { type: 'call' }, { type: 'fold' }, { type: 'call' }];
  let i = 0;
  for (; i < 2; i++) e.act(e.currentPlayer!.id, script[i]);
  const snap = JSON.parse(JSON.stringify(e.toSnapshot())); // as if read back from the database
  const restored = PokerEngine.fromSnapshot(snap);
  for (let j = i; j < script.length; j++) {
    e.act(e.currentPlayer!.id, script[j]);
    restored.act(restored.currentPlayer!.id, script[j]);
  }
  // Play both to the end with checks/calls: identical cards and results prove the deck was restored exactly.
  let guard = 0;
  while (e.isHandInProgress && guard++ < 50) {
    const l = e.getLegalActions(e.currentPlayer!.id)!;
    const a: PlayerAction = l.canCheck ? { type: 'check' } : { type: 'call' };
    e.act(e.currentPlayer!.id, a);
    restored.act(restored.currentPlayer!.id, a);
  }
  assert.deepEqual(restored.board, e.board, 'same board after restore');
  assert.deepEqual(restored.players.map(p => p.chips), e.players.map(p => p.chips), 'same chips');
  assert.deepEqual(restored.winners, e.winners);
  restored.startHand(); e.startHand();
  assert.equal(restored.handNumber, e.handNumber);
  console.log('✓ save mid-hand, restore, identical continuation');
}
