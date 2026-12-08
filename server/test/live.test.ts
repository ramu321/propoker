// Restart in the middle of a hand: the table comes back exactly where it was. Run: npm test (in /server)
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TableView } from '../../src/app/poker/protocol';
import { Transport } from '../src/room';
import { RoomManager } from '../src/rooms';
import { FileStore } from '../src/store';

const timing = { nextHandDelayMs: 1, disconnectGraceMs: 50, disconnectedTurnMs: 20 };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function server(dir: string) {
  const views = new Map<string, TableView>();
  const transport: Transport = { sendState: (s, v) => views.set(s, v), sendPhotos: () => {}, peerLeft: () => {}, closed: () => {} };
  const store = new FileStore(dir);
  return { store, views, manager: new RoomManager(store, transport, timing) };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'poker-live-'));
  try {
    // ---- server 1: start a hand and play a few actions
    const s1 = server(dir);
    await s1.store.init();
    const room = s1.manager.createQuick({ smallBlind: 1, bigBlind: 2, startingChips: 200 });
    const a = room.join('sa', 'Alice', '🦊')!;
    const b = room.join('sb', 'Bob', '🐻')!;
    const c = room.join('sc', 'Cara', '🐼', undefined, null, { userId: 'user-cara' })!;
    room.start(a.id);
    room.act(room.engine.currentPlayer!.id, { type: 'raise', amount: 8 });
    room.act(room.engine.currentPlayer!.id, { type: 'call' });
    room.act(room.engine.currentPlayer!.id, { type: 'call' }); // -> flop
    room.chat; room.sendChat(b.id, 'nice flop');
    const before = {
      street: room.engine.street,
      board: room.engine.board,
      current: room.engine.currentPlayer!.id,
      chips: room.engine.players.map(p => [p.id, p.chips, p.totalCommitted]),
      cards: room.engine.players.map(p => [p.id, p.holeCards]),
      pot: room.engine.totalPot,
    };
    assert.equal(before.street, 'flop');
    await sleep(400); // debounce
    await room.flush();
    // The server dies: no dispose, no goodbye.

    // ---- server 2: fresh process, same database
    const s2 = server(dir);
    await s2.store.init();
    const opened = await s2.manager.open(room.id.toLowerCase(), { clientKey: 'x' });
    assert.ok(opened.ok, 'room found after restart');
    const r2 = opened.room;
    assert.notEqual(r2, room);
    assert.equal(r2.engine.street, before.street);
    assert.deepEqual(r2.engine.board, before.board, 'same flop');
    assert.equal(r2.engine.currentPlayer!.id, before.current, 'same player to act');
    assert.deepEqual(r2.engine.players.map(p => [p.id, p.chips, p.totalCommitted]), before.chips, 'same chips and bets');
    assert.deepEqual(r2.engine.players.map(p => [p.id, p.holeCards]), before.cards, 'same hole cards');
    assert.equal(r2.engine.totalPot, before.pot);
    assert.equal(r2.chat.at(-1)?.text, 'nice flop', 'chat restored');
    assert.equal(r2.paused, true, 'paused until players return');
    assert.equal(r2.act(before.current, { type: 'check' }), 'The game is paused');
    console.log('✓ restart mid-hand: same board, cards, chips, bets, turn and chat');

    // ---- players reconnect (guests by token, signed-in by account); game resumes by itself
    r2.join('sa2', 'Alice', '🦊', a.token);
    assert.equal(r2.paused, true, 'still waiting for others');
    r2.join('sc2', 'Cara', '🐼', undefined, null, { userId: 'user-cara' });
    assert.equal(r2.paused, true);
    r2.join('sb2', 'Bob', '🐻', b.token);
    assert.equal(r2.paused, false, 'resumed automatically when everyone was back');
    assert.equal(r2.members.size, 3, 'no duplicate seats');
    assert.equal(s2.views.get('sb2')!.players.find(p => p.id === b.id)!.holeCards.every(Boolean), true, 'Bob sees his own cards again');

    // Finish the hand: chip totals still add up.
    while (r2.engine.isHandInProgress) {
      const cur = r2.engine.currentPlayer!.id;
      const l = r2.engine.getLegalActions(cur)!;
      assert.equal(r2.act(cur, l.canCheck ? { type: 'check' } : { type: 'call' }), null);
    }
    assert.equal(r2.engine.players.reduce((s, p) => s + p.chips, 0), 600, 'chips conserved across the restart');
    await r2.flush();
    const hist = await r2.history(a.id);
    assert.equal(hist.hands.length, 1, 'the restored hand is saved to history');
    assert.equal(hist.hands[0].handNumber, 1);
    console.log('✓ players reconnect into the same seats; game resumes and finishes; hand saved');

    // ---- a game paused on purpose stays paused after a restart
    r2.pause(a.id, true);
    await sleep(400);
    await r2.flush();
    const s3 = server(dir);
    await s3.store.init();
    const r3 = (await s3.manager.open(room.id, { clientKey: 'y' }) as { ok: true; room: typeof room }).room;
    r3.join('sa3', 'Alice', '', a.token);
    r3.join('sb3', 'Bob', '', b.token);
    r3.join('sc3', 'Cara', '', undefined, null, { userId: 'user-cara' });
    assert.equal(r3.paused, true, 'paused by a player: waits for Resume');
    assert.equal(r3.pause(b.id, false), null);
    assert.equal(r3.paused, false);
    console.log('✓ deliberate pause survives a restart');
    r3.dispose();

    // ---- permanent room: restored game still needs the PIN; deleting removes saved state
    const s4 = server(dir);
    await s4.store.init();
    const named = await s4.manager.createNamed('AllinMafia', '2468', {});
    assert.ok(named.ok);
    const n = named.room;
    const x = n.join('nx', 'X', '')!;
    n.join('ny', 'Y', '');
    n.start(x.id);
    await sleep(400);
    await n.flush();
    const s5 = server(dir);
    await s5.store.init();
    assert.ok(!(await s5.manager.open('AllinMafia', { clientKey: 'z' })).ok, 'PIN still required');
    const back = await s5.manager.open('AllinMafia', { clientKey: 'z', token: x.token, pin: '2468' });
    assert.ok(back.ok && back.room.engine.handNumber === 1 && back.room.engine.isHandInProgress, 'hand in progress restored');
    await s5.manager.deleteNamed('allinmafia', 'deleted');
    assert.equal(await s5.store.loadLiveState('allinmafia'), null, 'saved state removed with the room');
    console.log('✓ permanent rooms: PIN still enforced; delete removes saved state');

    // ---- old quick tables are pruned; permanent rooms are kept
    await s5.store.pruneLiveStates(0);
    assert.equal(await s5.store.loadLiveState(room.key), null, 'idle quick table cleaned up');
    console.log('✓ idle quick tables pruned');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
