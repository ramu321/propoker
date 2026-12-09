// Spectators, the session money ledger, the next-hand countdown and run-outs. Run with: npm test (inside /server)
import assert from 'node:assert/strict';
import { TableView } from '../../src/app/poker/protocol';
import { Room, Transport, validateSettings } from '../src/room';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function makeRoom(timing: { nextHandDelayMs?: number } = { nextHandDelayMs: 1 }) {
  const views = new Map<string, TableView>();
  const transport: Transport = { sendState: (s, v) => views.set(s, v), sendPhotos: () => {}, peerLeft: () => {}, closed: () => {} };
  const room = new Room('SESS', validateSettings({ startingChips: 1000, bigBlind: 20 }), transport,
    { disconnectGraceMs: 40, disconnectedTurnMs: 20, ...timing });
  return { room, views };
}

async function main() {
  // ---- ledger: leave with $X, come back with it, rebuy, profit/loss in the notices
  {
    const { room, views } = makeRoom();
    const a = room.join('sA', 'Alice', '')!;
    const b = room.join('sB', 'Bob', '')!;
    room.engine.find(b.id)!.chips = 333;
    room.engine.find(a.id)!.chips = 1667;
    room.leave(b.id);
    const lastNotice = () => views.get('sA')!.chat.filter(m => m.system).at(-1)!.text;
    assert.match(lastNotice(), /leaves with \$333 · bought in \$1,000 · down \$667/);
    let row = views.get('sA')!.ledger.find(r => r.name === 'Bob')!;
    assert.deepEqual([row.buyIn, row.chips, row.present], [1000, 333, false]);

    // Bob comes back (new device / new connection): same session balance, no new buy-in.
    const b2 = room.join('sB2', 'Bob', '')!;
    assert.equal(room.engine.find(b2.id)!.chips, 333);
    assert.match(lastNotice(), /Bob is back with \$333 · bought in \$1,000 so far/);

    // Busts twice and rebuys twice → total buy-in $3,000.
    room.engine.find(b2.id)!.chips = 0;
    room.rebuy(b2.id);
    room.engine.find(b2.id)!.chips = 0;
    room.rebuy(b2.id);
    room.engine.find(b2.id)!.chips = 625;
    room.leave(b2.id);
    assert.match(lastNotice(), /leaves with \$625 · bought in \$3,000 · down \$2,375/);

    room.engine.find(a.id)!.chips = 2500;
    room.leave(a.id);
    assert.equal(views.get('sA')!.chat.length > 0, true);
    console.log('✓ ledger: exit balance, rejoin keeps balance, rebuys, profit / loss');
    room.dispose();
  }

  // ---- spectators get the next free seat
  {
    const { room, views } = makeRoom();
    const people = Array.from({ length: 11 }, (_, i) => room.join('s' + i, 'P' + i, '')!);
    const watcher = people[10];
    assert.deepEqual(views.get('s0')!.spectators.map(s => s.name), ['P10']);
    assert.equal(views.get('s10')!.legal, null);
    room.sendChat(watcher.id, 'hi from the rail');
    assert.ok(views.get('s0')!.chat.some(m => m.text === 'hi from the rail'), 'watchers can chat');
    room.leave(people[2].id);
    assert.ok(room.engine.find(watcher.id), 'watcher took the free seat');
    assert.equal(views.get('s0')!.spectators.length, 0);
    assert.match(views.get('s0')!.chat.filter(m => m.system).at(-1)!.text, /P10 took a seat/);
    console.log('✓ spectators take the next free seat');
    room.dispose();
  }

  // ---- everyone folds: rest of the board shown, winner's cards stay hidden, leaver removed
  {
    const { room, views } = makeRoom({ nextHandDelayMs: 10_000 });
    const a = room.join('sA', 'A', '')!;
    const b = room.join('sB', 'B', '')!;
    const c = room.join('sC', 'C', '')!;
    room.start(a.id);
    // C leaves mid-hand; the others fold to one player.
    room.leave(c.id);
    for (let i = 0; i < 5 && room.engine.isHandInProgress; i++) {
      const cur = room.engine.currentPlayer!;
      room.act(cur.id, { type: 'fold' });
    }
    const v = views.get('sA')!;
    assert.equal(v.street, 'showdown');
    assert.equal(v.board.length, 5, 'board run out');
    assert.equal(v.runOutFrom, 0);
    const winner = v.winners[0].playerId;
    if (winner !== a.id) assert.ok(v.players.find(p => p.id === winner)!.holeCards.every(x => x === null), "winner's cards stay hidden");
    assert.ok(!v.players.some(p => p.id === c.id), 'player who left is gone after the hand');
    assert.ok(v.nextHandInMs! > 9000 && v.nextHandInMs! <= 10_000, 'countdown to the next hand');
    console.log('✓ run-out after folds, leaver removed, next-hand countdown');

    room.setTiming(a.id, { handDelaySeconds: 8 });
    assert.equal(room.settings.handDelaySeconds, 8);
    room.setTiming(a.id, { handDelaySeconds: 999 });
    assert.equal(room.settings.handDelaySeconds, 60, 'clamped');
    assert.equal(validateSettings({}).handDelaySeconds, 5, 'default 5 s');
    console.log('✓ seconds between hands setting');
    void b;
    room.dispose();
  }

  // ---- snapshot keeps the ledger and spectators
  {
    const { room } = makeRoom();
    for (let i = 0; i < 11; i++) room.join('s' + i, 'P' + i, '');
    const snap = JSON.parse(JSON.stringify(room.snapshot()));
    const transport: Transport = { sendState: () => {}, sendPhotos: () => {}, peerLeft: () => {}, closed: () => {} };
    const r2 = Room.restore(snap, transport, { disconnectGraceMs: 40, disconnectedTurnMs: 20, nextHandDelayMs: 1 });
    const v = r2.viewFor([...r2.members.keys()][0]);
    assert.equal(v.spectators.length, 1);
    assert.equal(v.ledger.length, 10);
    r2.dispose();
    room.dispose();
    console.log('✓ restart keeps ledger and spectators');
  }
  await sleep(1);
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
