// Permanent rooms, PINs, storage and hand history. Run with: npm test (inside /server)
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TableView } from '../../src/app/poker/protocol';
import { Transport } from '../src/room';
import { RoomManager, hashPin, roomNameKey, verifyPin } from '../src/rooms';
import { FileStore } from '../src/store';

const timing = { nextHandDelayMs: 1, disconnectGraceMs: 50, disconnectedTurnMs: 20 };

function setup(dir: string, adminKey = '') {
  const views = new Map<string, TableView>();
  const closed: [string, string][] = [];
  const transport: Transport = {
    sendState: (s, v) => views.set(s, v), sendPhotos: () => {}, peerLeft: () => {},
    closed: (s, r) => closed.push([s, r]),
  };
  const store = new FileStore(dir);
  return { store, views, closed, manager: new RoomManager(store, transport, timing, adminKey) };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'poker-'));
  try {
    // ---- names & PIN hashing
    assert.equal(roomNameKey('AllInAmigos'), 'allinamigos');
    assert.equal(roomNameKey('ab'), null, 'too short');
    assert.equal(roomNameKey('health'), null, 'reserved');
    assert.equal(roomNameKey('bad name!'), null);
    const h = await hashPin('1234');
    assert.ok(!h.includes('1234'), 'PIN not stored in plain text');
    assert.equal(await verifyPin('1234', h), true);
    assert.equal(await verifyPin('4321', h), false);
    console.log('✓ room names & PIN hashing');

    // ---- create + join with PIN
    const a = setup(dir);
    await a.store.init();
    assert.equal((await a.manager.createNamed('AllInAmigos', '12', {})).ok, false, 'short PIN rejected');
    const created = await a.manager.createNamed('AllInAmigos', '2468', { smallBlind: 1, bigBlind: 2, startingChips: 300 });
    assert.ok(created.ok);
    const room = created.room;
    assert.equal(room.named, true);
    assert.equal(room.key, 'allinamigos');
    const dup = await a.manager.createNamed('allinamigos', '1111', {});
    assert.ok(!dup.ok && /taken/.test(dup.error));

    const noPin = await a.manager.open('allinamigos', { clientKey: 'ip1' });
    assert.ok(!noPin.ok && noPin.needsPin);
    const wrong = await a.manager.open('AllInAmigos', { pin: '0000', clientKey: 'ip1' });
    assert.ok(!wrong.ok && wrong.error === 'Wrong PIN');
    const right = await a.manager.open('ALLINAMIGOS', { pin: '2468', clientKey: 'ip1' });
    assert.ok(right.ok && right.room === room, 'case-insensitive name lookup');

    // Reconnect token skips the PIN.
    const alice = room.join('sA', 'Alice', '🦊')!;
    const viaToken = await a.manager.open('allinamigos', { token: alice.token, clientKey: 'ip9' });
    assert.ok(viaToken.ok);

    // Lockout after 5 wrong PINs from the same client.
    for (let i = 0; i < 5; i++) await a.manager.open('allinamigos', { pin: '9999', clientKey: 'ip2' });
    const locked = await a.manager.open('allinamigos', { pin: '2468', clientKey: 'ip2' });
    assert.ok(!locked.ok && /Too many/.test(locked.error), 'locked out');
    assert.ok((await a.manager.open('allinamigos', { pin: '2468', clientKey: 'ip3' })).ok, 'other clients unaffected');
    console.log('✓ create, PIN required, wrong PIN, token bypass, lockout');

    // Quick tables still work without a PIN.
    const quick = a.manager.createQuick({});
    assert.ok((await a.manager.open(quick.id.toLowerCase(), { clientKey: 'x' })).ok);
    console.log('✓ quick tables need no PIN');

    // ---- play hands: each is saved with full details
    const bob = room.join('sB', 'Bob', '🐻')!;
    room.start(alice.id);
    for (let hand = 0; hand < 3; hand++) {
      while (room.engine.isHandInProgress) {
        const cur = room.engine.currentPlayer!.id;
        const legal = room.engine.getLegalActions(cur)!;
        room.act(cur, legal.canCheck ? { type: 'check' } : { type: 'call' }); // play to showdown
      }
      await new Promise(r => setTimeout(r, 15)); // next hand auto-deals
    }
    await room.flush();
    const hist = await room.history(alice.id);
    assert.ok(hist.hands.length >= 3, `saved ${hist.hands.length} hands`);
    const h1 = hist.hands[0];
    assert.equal(h1.handNumber, 1);
    assert.equal(h1.board.length, 5);
    assert.equal(h1.players.length, 2);
    assert.ok(h1.actions.some(x => x.kind === 'flop') && h1.actions.some(x => x.kind === 'river'));
    assert.equal(h1.players.reduce((s, p) => s + p.net, 0), 0, 'chips conserved in record');
    assert.ok(h1.players.every(p => p.showed && p.cards.every(Boolean)), 'showdown cards visible');
    assert.ok(h1.players.every(p => p.handName), 'hand names recorded');
    assert.equal(hist.sessions.length, 1);
    console.log(`✓ ${hist.hands.length} hands saved with players, board, actions and results`);

    // A folded hand: the folder's cards stay hidden from the other player.
    while (room.engine.isHandInProgress) {
      const cur = room.engine.currentPlayer!.id;
      room.act(cur, cur === bob.id ? { type: 'fold' } : (room.engine.getLegalActions(cur)!.canCheck ? { type: 'check' } : { type: 'call' }));
    }
    room.pause(alice.id, true); // hold the next deal so the test can look at this finished hand
    await room.flush();
    const last = (await room.history(alice.id)).hands.at(-1)!;
    const bobRow = last.players.find(p => p.id === bob.id)!;
    assert.ok(bobRow.folded && bobRow.cards.every(c => c === null), "Alice can't see Bob's folded cards");
    const bobView = (await room.history(bob.id)).hands.at(-1)!.players.find(p => p.id === bob.id)!;
    assert.ok(bobView.cards.every(Boolean), 'Bob sees his own cards');
    console.log('✓ history hides mucked cards from other players');

    // "Show my cards" after folding: visible at the table and saved in history.
    assert.equal(room.engine.street, 'showdown');
    assert.equal(room.showCards(bob.id), null);
    const tableView = a.views.get('sA')!;
    assert.ok(tableView.players.find(p => p.id === bob.id)!.holeCards.every(Boolean), 'Alice sees Bob\'s shown cards');
    assert.deepEqual(tableView.shownIds, [bob.id]);
    assert.ok(room.engine.log.at(-1)!.text.startsWith('Bob shows'));
    const shownRow = (await room.history(alice.id)).hands.at(-1)!.players.find(p => p.id === bob.id)!;
    assert.ok(shownRow.showed && shownRow.cards.every(Boolean), 'shown cards recorded in history');
    assert.ok(shownRow.handName, 'hand name recorded for shown cards');
    console.log('✓ show cards after folding (table + history)');

    // ---- reset starts a new session; settings persist for the named room
    room.reset(alice.id, { smallBlind: 2, bigBlind: 5, startingChips: 500 });
    room.start(alice.id);
    while (room.engine.isHandInProgress) room.act(room.engine.currentPlayer!.id, { type: 'fold' });
    await room.flush();
    const afterReset = await room.history(alice.id);
    assert.equal(afterReset.sessions.length, 2, 'new session after reset');
    assert.equal(afterReset.hands.length, 1);
    const older = await room.history(alice.id, afterReset.sessions[1].id);
    assert.ok(older.hands.length >= 4, 'previous session still available');
    console.log('✓ reset starts a new session; old sessions kept');
    room.dispose();
    await room.flush();

    // ---- "server restart": a fresh manager on the same storage brings the room back
    const b = setup(dir);
    await b.store.init();
    const revived = await b.manager.open('AllInAmigos', { pin: '2468', clientKey: 'ipZ' });
    assert.ok(revived.ok, 'room revived from storage');
    assert.equal(revived.room.id, 'AllInAmigos');
    assert.deepEqual([revived.room.settings.smallBlind, revived.room.settings.bigBlind, revived.room.settings.startingChips], [2, 5, 500]);
    assert.ok(!(await b.manager.open('AllInAmigos', { pin: '1111', clientKey: 'ipZ' })).ok, 'PIN still enforced');
    const carol = revived.room.join('sC', 'Carol', '');
    const oldSessions = await revived.room.history(carol!.id);
    assert.equal(oldSessions.sessions.length, 2, 'sessions survive restart');
    revived.room.dispose();
    console.log('✓ permanent room, settings and history survive a restart');

    // ---- change PIN from inside the room
    assert.equal((await b.manager.changePin(revived.room, '12')).ok, false);
    assert.ok((await b.manager.changePin(revived.room, '777777')).ok);
    assert.ok(!(await b.manager.open('AllInAmigos', { pin: '2468', clientKey: 'ipQ' })).ok, 'old PIN rejected');
    assert.ok((await b.manager.open('AllInAmigos', { pin: '777777', clientKey: 'ipQ' })).ok, 'new PIN works');
    console.log('✓ change PIN');

    // ---- forgotten PIN: site owner deletes the room with ADMIN_KEY, then the name is free again
    const c = setup(dir, 'owner-secret-123');
    await c.store.init();
    const live = await c.manager.open('AllInAmigos', { pin: '777777', clientKey: 'ipR' });
    assert.ok(live.ok);
    live.room.join('sDan', 'Dan', '');
    assert.equal((await c.manager.ownerDelete('AllInAmigos', 'wrong', 'ipR')).error, 'Wrong admin key');
    for (let i = 0; i < 5; i++) await c.manager.ownerDelete('AllInAmigos', 'nope', 'ipS');
    assert.match((await c.manager.ownerDelete('AllInAmigos', 'owner-secret-123', 'ipS')).error!, /Too many/, 'owner key lockout');
    assert.deepEqual(await c.manager.ownerDelete('AllInAmigos', 'owner-secret-123', 'ipR'), { ok: true });
    assert.deepEqual(c.closed, [['sDan', 'This room was deleted by the site owner']], 'players inside are sent to the lobby');
    assert.equal(await c.store.getRoom('allinamigos'), null);
    assert.equal((await c.store.listSessions('allinamigos', 10)).length, 0, 'history deleted too');
    const recreated = await c.manager.createNamed('AllInAmigos', '1357', {});
    assert.ok(recreated.ok, 'name can be created again');
    assert.ok((await c.manager.open('allinamigos', { pin: '1357', clientKey: 'ipT' })).ok);
    assert.equal((await setup(dir).manager.ownerDelete('x', 'y', 'z')).ok, false, 'no ADMIN_KEY = owner tools off');
    console.log('✓ owner deletes a room with a forgotten PIN; name reusable');

    // ---- members can delete their own permanent room
    assert.ok(await c.manager.deleteNamed('allinamigos', 'Ravi deleted this room'));
    assert.equal(await c.store.getRoom('allinamigos'), null);
    console.log('✓ member deletes room');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
