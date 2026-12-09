// "Joined / left the table" notices in the chat. Run with: npm test (inside /server)
import assert from 'node:assert/strict';
import { TableView } from '../../src/app/poker/protocol';
import { Room, Transport, validateSettings } from '../src/room';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function main() {
  const views = new Map<string, TableView>();
  const transport: Transport = { sendState: (s, v) => views.set(s, v), sendPhotos: () => {}, peerLeft: () => {}, closed: () => {} };
  const room = new Room('NOTICE', validateSettings({}), transport, { nextHandDelayMs: 1, disconnectGraceMs: 40, disconnectedTurnMs: 20 });
  const sys = () => views.get('sA')!.chat.filter(m => m.system).map(m => `${m.system}:${m.text}`);

  const a = room.join('sA', 'Alice', '🦊')!;
  const b = room.join('sB', 'Bob', '🐻')!;
  assert.deepEqual(sys(), ['join:👋 Alice joined the table · buy-in $1,000', 'join:👋 Bob joined the table · buy-in $1,000']);
  assert.equal(views.get('sA')!.chat.find(m => m.text.includes('Bob'))!.from, b.id, 'notice carries the player id');

  // A quick reconnect (phone screen locked for a moment) doesn't spam the chat.
  room.disconnect(b.id, 'sB');
  room.join('sB2', 'Bob', '🐻', b.token);
  assert.equal(sys().length, 2);

  room.sendChat(a.id, 'hi');
  room.leave(b.id);
  assert.match(sys().at(-1)!, /^leave:🚪 Bob left the table · leaves with \$1,000 · bought in \$1,000 · broke even$/);
  assert.equal(views.get('sA')!.chat.filter(m => !m.system).length, 1, 'normal chat untouched');

  // Dropped for longer than the grace period → removed → "left".
  const c = room.join('sC', 'Cara', '🐱')!;
  room.disconnect(c.id, 'sC');
  await sleep(80);
  assert.match(sys().at(-1)!, /^leave:🚪 Cara left the table/);
  console.log('✓ join / leave notices in chat');
  room.dispose();
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
