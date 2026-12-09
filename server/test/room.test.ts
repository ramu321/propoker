// Run with: npm test (inside /server)
import assert from 'node:assert/strict';
import { PlayerAction } from '../../src/app/poker/models';
import { TableView } from '../../src/app/poker/protocol';
import { Room, Transport, validateSettings } from '../src/room';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function makeRoom(turnSeconds = 30) {
  const views = new Map<string, TableView>(); // socketId -> last view
  const left: string[] = [];
  const photos = new Map<string, Record<string, string>>();
  const transport: Transport = {
    sendState: (sid, v) => views.set(sid, v),
    sendPhotos: (sid, p) => photos.set(sid, p),
    peerLeft: (_r, peer) => left.push(peer),
    closed: () => {},
  };
  const room = new Room('TEST01', { ...validateSettings({ bigBlind: 20 }), turnSeconds }, transport,
    { nextHandDelayMs: 1, disconnectGraceMs: 50, disconnectedTurnMs: 20 });
  return { room, views, left, photos };
}

function randomAction(v: TableView): PlayerAction {
  const l = v.legal!;
  const r = Math.random();
  if (r < 0.15) return { type: 'fold' };
  if (r < 0.25 && (l.canBet || l.canRaise)) return { type: 'allin' };
  if (r < 0.45 && (l.canBet || l.canRaise)) {
    return { type: l.canBet ? 'bet' : 'raise', amount: l.minRaiseTo + Math.floor(Math.random() * 40) };
  }
  return l.canCheck ? { type: 'check' } : { type: 'call' };
}

async function main() {
  // ---- joining, host, privacy
  {
    const { room, views } = makeRoom();
    const a = room.join('sA', 'Alice', '🦊')!;
    const b = room.join('sB', 'Bob', '🐻')!;
    const c = room.join('sC', 'Cara', '🐼')!;
    assert.equal(room.hostId, a.id);
    assert.equal(room.start('stranger'), 'Not at this table');
    assert.equal(room.start(b.id), null, 'any player can start');

    const va = views.get('sA')!;
    const mine = va.players.find(p => p.id === a.id)!;
    const theirs = va.players.find(p => p.id === b.id)!;
    assert.ok(mine.holeCards.every(Boolean), 'I see my cards');
    assert.ok(theirs.holeCards.every(x => x === null), 'I cannot see their cards');
    assert.equal(theirs.holeCards.length, 2);

    // Only the player to act gets legal actions.
    const current = va.currentPlayerId!;
    const sid = { [a.id]: 'sA', [b.id]: 'sB', [c.id]: 'sC' };
    assert.ok(views.get(sid[current])!.legal);
    for (const id of [a.id, b.id, c.id].filter(x => x !== current)) assert.equal(views.get(sid[id])!.legal, null);
    assert.ok(room.act(Object.keys(sid).find(x => x !== current)!, { type: 'fold' }), 'acting out of turn is rejected');
    room.dispose();
    console.log('✓ anyone can start, privacy, turn enforcement');
  }

  // ---- reconnect with token keeps seat & chips; grace period removal
  {
    const { room, views, left } = makeRoom();
    const a = room.join('s1', 'Alice', '')!;
    room.join('s2', 'Bob', '');
    room.disconnect(a.id, 's1');
    assert.deepEqual(left, [a.id]);
    assert.equal(views.get('s2')!.players.find(p => p.id === a.id)!.connected, false);
    const again = room.join('s1b', 'Alice', '', a.token)!;
    assert.equal(again.id, a.id);
    assert.equal(room.members.size, 2);
    room.disconnect(a.id, 's1'); // stale socket — must be ignored
    assert.ok(room.members.get(a.id)!.socketId === 's1b');

    room.disconnect(a.id, 's1b');
    await sleep(80);
    assert.equal(room.members.size, 1, 'dropped after grace period');
    assert.equal(room.engine.players.length, 1);
    room.dispose();
    console.log('✓ reconnect & grace period');
  }

  // ---- admin reset mid-hand: fresh stacks, new blinds, back to lobby, can deal again
  {
    const { room, views } = makeRoom();
    const a = room.join('sA', 'A', '')!;
    const b = room.join('sB', 'B', '')!;
    room.join('sC', 'C', '');
    room.start(a.id);
    const cur = room.engine.currentPlayer!.id;
    room.act(cur, { type: 'raise', amount: 100 });
    assert.equal(room.reset('stranger', {}), 'Not at this table');
    assert.equal(room.reset(b.id, { smallBlind: 1, bigBlind: 2, startingChips: 500 }), null);
    assert.equal(room.phase, 'lobby');
    assert.equal(room.engine.isHandInProgress, false);
    assert.ok(room.engine.players.every(p => p.chips === 500 && p.totalCommitted === 0));
    const v = views.get('sB')!;
    assert.equal(v.phase, 'lobby');
    assert.deepEqual([v.settings.smallBlind, v.settings.bigBlind, v.settings.startingChips], [1, 2, 500]);
    await sleep(20);
    assert.equal(room.engine.handNumber, 0, 'no auto-deal after reset');
    assert.equal(room.start(a.id), null);
    assert.equal(room.engine.handNumber, 1);
    assert.equal(room.engine.totalPot, 3, 'new blinds posted');
    room.dispose();
    console.log('✓ admin reset');
  }

  // ---- defaults & typed buy-in
  {
    assert.deepEqual(validateSettings({}), { bigBlind: 2, smallBlind: 1, startingChips: 1000, turnSeconds: 30, theme: 'auto', handDelaySeconds: 5 });
    assert.equal(validateSettings({ bigBlind: 2, startingChips: 750 }).startingChips, 750);
    assert.equal(validateSettings({ bigBlind: 2, startingChips: 5 }).startingChips, 20, 'min 10 BB');
    console.log('✓ $1/$2 defaults, custom buy-in');
  }

  // ---- pause freezes the table and clock
  {
    const { room, views } = makeRoom(1); // 1-second turns
    const a = room.join('sA', 'A', '')!;
    const b = room.join('sB', 'B', '')!;
    assert.equal(room.pause(a.id, true), 'The game has not started');
    room.start(a.id);
    const cur = room.engine.currentPlayer!.id;
    assert.equal(room.pause(b.id, true), null);
    assert.equal(views.get('sA')!.paused, true);
    assert.equal(views.get('sA')!.pausedBy, 'B');
    assert.equal(views.get(cur === a.id ? 'sA' : 'sB')!.legal, null, 'no actions while paused');
    assert.equal(room.act(cur, { type: 'call' }), 'The game is paused');
    await sleep(1300);
    assert.equal(room.engine.currentPlayer!.id, cur, 'clock frozen: no auto-fold while paused');
    assert.equal(room.pause(a.id, false), null);
    assert.equal(room.paused, false);
    assert.ok(views.get('sA')!.turnRemainingMs! > 0);
    assert.equal(room.act(cur, { type: 'call' }), null);
    room.dispose();
    console.log('✓ pause / resume');
  }

  // ---- profile: rename + photo validation, photos sent separately
  {
    const { room, views, photos } = makeRoom();
    const okPhoto = 'data:image/jpeg;base64,' + 'A'.repeat(100);
    const a = room.join('sA', 'A', '🦊', undefined, okPhoto)!;
    room.join('sB', 'B', '', undefined, 'javascript:alert(1)');
    assert.deepEqual(Object.keys(photos.get('sB')!), [a.id], 'only valid photos are shared');
    room.updateProfile(a.id, { name: 'Ace<b>', avatar: '🐯', photo: null });
    const me = views.get('sB')!.players.find(p => p.id === a.id)!;
    assert.equal(me.name, 'Aceb');
    assert.equal(me.avatar, '🐯');
    assert.deepEqual(photos.get('sB'), {});
    room.dispose();
    console.log('✓ profiles & photos');
  }

  // ---- event kinds for sounds: raise then re-raise
  {
    const { room } = makeRoom();
    const ids = ['A', 'B', 'C'].map((n, i) => room.join('s' + i, n, '')!.id);
    room.start(ids[0]);
    room.act(room.engine.currentPlayer!.id, { type: 'raise', amount: 60 });
    room.act(room.engine.currentPlayer!.id, { type: 'raise', amount: 200 });
    room.act(room.engine.currentPlayer!.id, { type: 'fold' });
    const kinds = room.engine.log.map(l => l.kind).filter(k => k && k !== 'info');
    assert.deepEqual(kinds.slice(0, 6), ['deal', 'blind', 'blind', 'raise', 'reraise', 'fold']);
    room.dispose();
    console.log('✓ event kinds (raise / re-raise)');
  }

  // ---- show cards: only after the hand ends, and cleared at the next deal
  {
    const { room, views } = makeRoom();
    const a = room.join('sA', 'A', '')!;
    const b = room.join('sB', 'B', '')!;
    room.start(a.id);
    assert.match(room.showCards(a.id)!, /once the hand is over/);
    room.act(room.engine.currentPlayer!.id, { type: 'fold' }); // heads-up: hand ends uncontested
    const winner = room.engine.winners[0].playerId;
    assert.equal(room.showCards(winner), null, 'winner can show a bluff');
    const other = winner === a.id ? 'sB' : 'sA';
    assert.ok(views.get(other)!.players.find(p => p.id === winner)!.holeCards.every(Boolean));
    await sleep(20); // next hand deals
    assert.equal(views.get(other)!.shownIds.length, 0, 'reset at next deal');
    assert.ok(views.get(other)!.players.find(p => p.id === winner)!.holeCards.every(c => c === null), 'hidden again');
    room.dispose();
    console.log('✓ show cards after the hand (bluff), hidden again next hand');
  }

  // ---- themes
  {
    const { room, views } = makeRoom();
    const a = room.join('sA', 'A', '')!;
    room.join('sB', 'B', '');
    assert.equal(views.get('sB')!.settings.theme, 'auto');
    assert.equal(room.setTheme(a.id, 'halloween'), null);
    assert.equal(views.get('sB')!.settings.theme, 'halloween', 'everyone gets the new theme');
    assert.equal(room.setTheme(a.id, 'not-a-theme'), 'Unknown theme');
    room.reset(a.id, { bigBlind: 4 });
    assert.equal(room.settings.theme, 'halloween', 'reset keeps the theme');
    room.dispose();
    console.log('✓ table themes sync and persist through reset');
  }

  // ---- table full
  {
    const { room } = makeRoom();
    for (let i = 0; i < 10; i++) assert.ok(room.join('s' + i, 'P' + i, ''));
    const late = room.join('s10', 'Late', '')!;
    assert.ok(late, 'an 11th person can still come in');
    assert.equal(room.engine.players.length, 10, '…but only 10 sit down');
    assert.ok(!room.engine.find(late.id));
    room.start([...room.members.keys()][3]);
    assert.equal(room.engine.players.filter(p => p.holeCards.length === 2).length, 10, '10 players dealt');
    for (let i = 11; i < 30; i++) assert.ok(room.join('s' + i, 'W' + i, ''));
    assert.equal(room.join('s30', 'TooMany', ''), null, '30 people max');
    room.dispose();
    console.log('✓ 10 seats, extra people watch (30 max)');
  }

  // ---- turn timer auto-acts
  {
    const { room } = makeRoom(30);
    const a = room.join('sA', 'A', '')!;
    room.join('sB', 'B', '');
    room.start(a.id);
    const first = room.engine.currentPlayer!.id;
    room.disconnect(first, first === a.id ? 'sA' : 'sB'); // disconnected → 20ms clock
    await sleep(60);
    assert.notEqual(room.engine.currentPlayer?.id, first, 'timed-out player was auto-acted');
    room.dispose();
    console.log('✓ turn timer');
  }

  // ---- long random game with joins/leaves mid-hand: chips must be conserved
  {
    const { room, views } = makeRoom();
    const sockets = new Map<string, string>(); // memberId -> socketId
    const add = (n: number) => {
      const m = room.join('sock' + n, 'P' + n, '')!;
      sockets.set(m.id, 'sock' + n);
      return m;
    };
    const host = add(0);
    add(1); add(2); add(3);
    room.start(host.id);

    let injected = 4 * room.settings.startingChips;
    let removedChips = 0;
    let next = 4;
    let steps = 0;

    while (room.engine.handNumber < 300 && steps++ < 50_000) {
      const cur = room.engine.currentPlayer;
      if (cur) {
        const v = views.get(sockets.get(cur.id)!)!;
        assert.ok(v.legal, 'current player has legal actions in their view');
        assert.equal(room.act(cur.id, randomAction(v)), null);
      } else {
        await sleep(2); // let the next hand be dealt
      }

      // Occasionally someone joins or leaves mid-hand.
      if (Math.random() < 0.01 && room.members.size < 10) {
        add(next++);
        injected += room.settings.startingChips;
      }
      if (Math.random() < 0.008 && room.members.size > 2) {
        const ids = [...room.members.keys()].filter(id => id !== room.hostId);
        const id = ids[Math.floor(Math.random() * ids.length)];
        const p = room.engine.find(id)!;
        // Chips they still hold walk out with them (whatever they committed stays in the pot).
        removedChips += p.chips;
        room.leave(id);
        sockets.delete(id);
      }
      for (const p of room.engine.players) {
        if (p.chips === 0 && room.members.has(p.id) && !room.engine.isHandInProgress) {
          room.rebuy(p.id);
          injected += room.settings.startingChips;
        }
      }

      if (!room.engine.isHandInProgress) {
        const onTable = room.engine.players.reduce((s, p) => s + p.chips, 0);
        // Players who left mid-hand are still in engine.players until the next deal; don't double count.
        const leftButSeated = room.engine.players.filter(p => !room.members.has(p.id)).reduce((s, p) => s + p.chips, 0);
        if (onTable - leftButSeated + removedChips !== injected) {
          console.log(room.engine.log.slice(-30).map(l => l.text).join('\n'));
          console.log(room.engine.players.map(p => [p.name, p.chips, room.members.has(p.id)]), removedChips, injected);
        }
        assert.equal(onTable - leftButSeated + removedChips, injected,
          `chips conserved (hand ${room.engine.handNumber})`);
      }
    }
    assert.ok(room.engine.handNumber >= 300, `played ${room.engine.handNumber} hands`);
    room.dispose();
    console.log(`✓ ${room.engine.handNumber} random hands with joins/leaves`);
  }
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
