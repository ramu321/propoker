// Accounts, staying logged in, and getting your seat back. Run: npm test (inside /server)
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TableView } from '../../src/app/poker/protocol';
import { AuthService, deviceLabel, hashToken } from '../src/auth';
import { Transport } from '../src/room';
import { RoomManager } from '../src/rooms';
import { FileStore } from '../src/store';

const timing = { nextHandDelayMs: 1, disconnectGraceMs: 30, disconnectedTurnMs: 20 };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function setup(dir: string) {
  const views = new Map<string, TableView>();
  const closed: [string, string][] = [];
  const transport: Transport = {
    sendState: (s, v) => views.set(s, v), sendPhotos: () => {}, peerLeft: () => {},
    closed: (s, r) => closed.push([s, r]),
  };
  const store = new FileStore(dir);
  return { store, views, closed, auth: new AuthService(store), manager: new RoomManager(store, transport, timing) };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'poker-auth-'));
  try {
    const a = setup(dir);
    await a.store.init();

    // ---- sign up / log in / stay logged in / log out
    assert.equal((await a.auth.register({ username: 'r', password: 'secret1' })).ok, false, 'short username');
    assert.equal((await a.auth.register({ username: 'ram', password: '123' })).ok, false, 'short password');
    const reg = await a.auth.register({ username: 'Ram', password: 'secret1', displayName: 'Ramana', avatar: '🦁' });
    assert.ok(reg.ok);
    assert.equal(reg.account.username, 'ram');
    assert.equal(reg.account.displayName, 'Ramana');
    assert.ok(!reg.user.passwordHash.includes('secret1'), 'password not stored in plain text');
    assert.equal((await a.auth.register({ username: 'RAM', password: 'other12' })).ok, false, 'username taken (case-insensitive)');

    assert.equal((await a.auth.login({ username: 'ram', password: 'nope' }, 'ip1')).ok, false);
    const login = await a.auth.login({ username: 'RAM', password: 'secret1' }, 'ip1');
    assert.ok(login.ok && login.user.id === reg.user.id);
    const resumed = await a.auth.resume(login.token);
    assert.equal(resumed?.id, reg.user.id, 'token keeps you logged in');
    await a.auth.logout(login.token);
    assert.equal(await a.auth.resume(login.token), null, 'logout invalidates the token');

    // devices + log out others + 30-day expiry
    const d1 = await a.auth.login({ username: 'ram', password: 'secret1' }, 'ipA', 'iPhone · Safari');
    const d2 = await a.auth.login({ username: 'ram', password: 'secret1' }, 'ipB', 'Windows · Chrome');
    assert.ok(d1.ok && d2.ok);
    const devs = await a.auth.devices(reg.user.id, d2.token);
    assert.ok(devs.some(d => d.device === 'iPhone · Safari') && devs.find(d => d.current)?.device === 'Windows · Chrome');
    await a.auth.logoutOthers(reg.user.id, d2.token);
    assert.equal(await a.auth.resume(d1.token), null, 'other device signed out');
    assert.equal((await a.auth.resume(d2.token))?.id, reg.user.id, 'this device still signed in');
    const tok = await a.store.getToken(hashToken(d2.token));
    tok!.lastUsedAt = Date.now() - 31 * 24 * 3600_000;
    (a.store as any).tokens.set(tok!.tokenHash, tok);
    assert.equal(await a.auth.resume(d2.token), null, 'unused for 30+ days: signed out');
    assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
    console.log('✓ device list, log out other devices, 30-day expiry');
    for (let i = 0; i < 8; i++) await a.auth.login({ username: 'ram', password: 'bad' }, 'ip2');
    assert.match((await a.auth.login({ username: 'ram', password: 'secret1' }, 'ip2') as { error: string }).error, /Too many/);
    console.log('✓ sign up, log in, stay logged in, log out, lockout');

    const updated = await a.auth.updateProfile(reg.user.id, { name: 'Ram K', avatar: '🐯' });
    assert.equal(updated?.displayName, 'Ram K');
    console.log('✓ profile saved on the account');

    // ---- same account = same seat, on any device
    const created = await a.manager.createNamed('AllinMafia', '2468', { startingChips: 1000 });
    assert.ok(created.ok);
    const room = created.room;
    const ramId = reg.user.id;
    const m1 = room.join('phone', 'Ram K', '🐯', undefined, null, { userId: ramId, chips: null })!;
    const bob = room.join('bobSock', 'Bob', '🐻')!;
    const m2 = room.join('laptop', 'Ram K', '🐯', undefined, null, { userId: ramId })!;
    assert.equal(m2.id, m1.id, 'same seat, not a duplicate player');
    assert.equal(room.engine.players.length, 2);
    assert.deepEqual(a.closed, [['phone', 'You joined this table from another device']], 'old device told to leave');
    console.log('✓ logging in on another device keeps the same seat');

    // ---- play a hand; stacks are saved per account
    room.start(ramId === m1.id ? bob.id : bob.id);
    while (room.engine.isHandInProgress) {
      const cur = room.engine.currentPlayer!.id;
      const l = room.engine.getLegalActions(cur)!;
      room.act(cur, cur === bob.id ? { type: 'fold' } : l.canCheck ? { type: 'check' } : { type: 'call' });
    }
    room.pause(bob.id, true);
    const ramChips = room.engine.find(m1.id)!.chips;
    assert.notEqual(ramChips, 1000, 'chips changed during the hand');
    await room.flush();
    assert.equal(await a.store.getStack(room.key, ramId), ramChips, 'stack saved');
    console.log(`✓ stack saved after each hand (${ramChips})`);

    // Hands are linked to the account across rooms.
    room.dispose();
    await room.flush();
    const myHands = await a.store.listUserHands(ramId, 10);
    assert.equal(myHands.length, 1);
    assert.equal(myHands[0].players.find(p => p.userId === ramId)?.endChips, ramChips);
    console.log('✓ hand history linked to the account');

    // ---- server restart: room revived, Ram gets his chips back and no PIN prompt
    const b = setup(dir);
    await b.store.init();
    const noPinGuest = await b.manager.open('AllinMafia', { clientKey: 'x' });
    assert.ok(!noPinGuest.ok && noPinGuest.needsPin, 'strangers still need the PIN');
    const back = await b.manager.open('AllinMafia', { clientKey: 'x', userId: ramId });
    assert.ok(back.ok, 'returning signed-in player skips the PIN');
    const chips = await b.store.getStack(back.room.key, ramId);
    const again = back.room.join('tablet', 'Ram K', '🐯', undefined, null, { userId: ramId, chips })!;
    assert.equal(back.room.engine.find(again.id)!.chips, ramChips, 'same chips after a restart');
    assert.ok((await b.auth.resume(login.token)) === null && (await b.auth.login({ username: 'ram', password: 'secret1' }, 'ip9')).ok, 'accounts survive restart');
    console.log('✓ after a restart: back in the room with the same chips, no PIN');

    // ---- reset clears saved stacks (everyone starts fresh)
    back.room.reset(again.id, { startingChips: 500 });
    await back.room.flush();
    assert.equal(await b.store.getStack(back.room.key, ramId), 500);
    console.log('✓ reset updates saved stacks');

    // ---- leaving saves the stack; rejoining later restores it
    back.room.leave(again.id);
    await back.room.flush();
    assert.equal(await b.store.getStack(back.room.key, ramId), 500);
    back.room.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
