// "My rooms": permanent rooms a signed-in player has joined. Run with: npm test (inside /server)
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transport } from '../src/room';
import { RoomManager } from '../src/rooms';
import { FileStore } from '../src/store';

const timing = { nextHandDelayMs: 1, disconnectGraceMs: 50, disconnectedTurnMs: 20 };
const transport: Transport = { sendState: () => {}, sendPhotos: () => {}, peerLeft: () => {}, closed: () => {} };

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'poker-myrooms-'));
  try {
    const store = new FileStore(dir);
    await store.init();
    const manager = new RoomManager(store, transport, timing);
    const a = await manager.createNamed('AllInAmigos', '2468', {});
    const b = await manager.createNamed('FridayFolds', '1357', {});
    assert.ok(a.ok && b.ok);

    assert.deepEqual(await store.listUserRooms('u1', 10), []);
    await store.touchUserRoom('u1', 'allinamigos');
    await new Promise(r => setTimeout(r, 5));
    await store.touchUserRoom('u1', 'fridayfolds');
    let rooms = await store.listUserRooms('u1', 10);
    assert.deepEqual(rooms.map(r => r.roomName), ['FridayFolds', 'AllInAmigos'], 'most recent first, display names');
    assert.deepEqual(await store.listUserRooms('u2', 10), [], 'per user');

    // Rooms you've joined don't ask for the PIN again; others still do.
    assert.ok((await manager.open('allinamigos', { clientKey: 'x', userId: 'u1' })).ok);
    const other = await manager.open('allinamigos', { clientKey: 'x', userId: 'u2' });
    assert.ok(!other.ok && other.needsPin);
    console.log('✓ my rooms list & PIN bypass');

    // Live counts.
    assert.deepEqual(manager.liveInfo('allinamigos').online, []);
    a.room.join('s1', 'Alice', '🦊');
    a.room.join('s2', 'Bob', '🐻');
    assert.deepEqual(manager.liveInfo('allinamigos').online, ['Alice', 'Bob']);
    assert.equal(manager.liveInfo('nosuchroom').online.length, 0);
    console.log('✓ online players per room');

    // Survives a restart (file store), forget and delete remove it.
    const again = new FileStore(dir);
    await again.init();
    assert.equal((await again.listUserRooms('u1', 10)).length, 2);
    await again.removeUserRoom('u1', 'fridayfolds');
    assert.deepEqual((await again.listUserRooms('u1', 10)).map(r => r.roomKey), ['allinamigos']);
    await again.deleteRoom('allinamigos');
    assert.deepEqual(await again.listUserRooms('u1', 10), []);
    assert.equal(await again.hasUserRoom('u1', 'allinamigos'), false);
    console.log('✓ forget / delete / restart');
    a.room.dispose();
    b.room.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
