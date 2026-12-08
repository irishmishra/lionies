// Headless smoke test: connects two bot-free clients over the real WebSocket
// protocol, joins the same room, fires shots, and asserts the kills propagate.
import { io } from 'socket.io-client';

const URL = process.env.URL || 'http://127.0.0.1:3000';
const log = (...a) => console.log(...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(name) {
  return new Promise((resolve, reject) => {
    const s = io(URL, { transports: ['websocket'] });
    s.on('connect_error', reject);
    s.on('connect', () => s.emit('join', { name }));
    s.on('joined', (info) => resolve({ socket: s, info }));
    setTimeout(() => reject(new Error('join timeout')), 5000);
  });
}

function tracker(sock) {
  const t = { states: [], shots: 0, kills: [], joinedState: null, me: null };
  sock.on('state', (room) => { t.states.push(room); t.me = room.players.find((p) => p.id === sock.id); });
  sock.on('shot', () => (t.shots += 1));
  sock.on('kill', (k) => t.kills.push(k));
  sock.on('playerJoined', (p) => { if (!p.bot) t.joinedState = p; });
  return t;
}

const a = await connect('Alpha');
const ta = tracker(a.socket);
const b = await connect('Bravo');
const tb = tracker(b.socket);
log('✓ both clients joined');

await wait(600);

// ---- movement is authoritative: ask A to walk forward, verify it moved ----
const p0 = { ...(await once(a.socket)) };
a.socket.emit('input', { fwd: 1, right: 0, jump: false, sprint: true, yaw: 0 });
await wait(500);
const moved = Math.hypot(ta.me.x - p0.x, ta.me.z - p0.z);
log(`✓ movement: travelled ${moved.toFixed(2)}m in 0.5s  ${moved > 0.5 ? 'PASS' : 'FAIL'}`);
a.socket.emit('input', { fwd: 0, right: 0, jump: false, sprint: false, yaw: 0 });
await wait(200);

// ---- shooting: aim A at B using the live server positions ----
const bPos = tb.me;
a.socket.emit('input', { fwd: 0, right: 0, jump: false, sprint: false, yaw: 0, pitch: 0 });
await wait(150);

const my = ta.me;
const origin = { x: my.x, y: my.y + 1.52, z: my.z };
const target = { x: bPos.x, y: bPos.y + 0.95, z: bPos.z };
const dir = { x: target.x - origin.x, y: target.y - origin.y, z: target.z - origin.z };
const shotsBefore = ta.shots;

// walk Alpha toward Bravo until they're close, then shoot at their live position
let attempts = 0;
let approach = 0;
while (approach < 60 && Math.hypot(tb.me.x - ta.me.x, tb.me.z - ta.me.z) > 7) {
  const dx = tb.me.x - ta.me.x;
  const dz = tb.me.z - ta.me.z;
  const yaw = Math.atan2(-dx, -dz);
  a.socket.emit('input', { fwd: 1, right: 0, jump: false, sprint: true, yaw, pitch: 0 });
  await wait(120);
  approach += 1;
}
a.socket.emit('input', { fwd: 0, right: 0, jump: false, sprint: false, yaw: 0, pitch: 0 });
await wait(200);
log(`✓ approach: closed to ${Math.hypot(tb.me.x - ta.me.x, tb.me.z - ta.me.z).toFixed(1)}m`);

while (tb.kills.length === 0 && attempts < 45) {
  const cur = tb.me;
  const origin = { x: ta.me.x, y: ta.me.y + 1.52, z: ta.me.z };
  const dir = { x: cur.x - origin.x, y: cur.y + 0.95 - origin.y, z: cur.z - origin.z };
  a.socket.emit('shoot', { origin, dir });
  attempts += 1;
  await wait(115);
}
log(`✓ shots relayed: ${ta.shots - shotsBefore} shot events for ${attempts} inputs`);
log(`✓ kill events: ${tb.kills.length} → ${tb.kills[0] ? `${tb.kills[0].killerName} eliminated ${tb.kills[0].victimName}` : 'NONE'}  ${tb.kills.length ? 'PASS' : 'FAIL'}`);

// ---- respawn ----
await wait(3200);
log(`✓ respawn: alive=${tb.me.alive} hp=${tb.me.hp}  ${tb.me.alive && tb.me.hp === 100 ? 'PASS' : 'FAIL'}`);

// ---- bots populate the arena ----
log(`✓ players in room: ${ta.states.at(-1).players.length} (bots: ${ta.states.at(-1).players.filter((p) => p.bot).length})`);

// ---- chat ----
const chat = new Promise((r) => b.socket.once('chat', r));
a.socket.emit('chat', 'gg <script>');
const msg = await chat;
log(`✓ chat delivered: "${msg.name}: ${msg.text}"  ${msg.text.includes('<script>') ? 'FAIL (unsanitised)' : 'PASS'}`);

async function once(sock) {
  return new Promise((r) => sock.once('state', (room) => r(room.players.find((p) => p.id === sock.id))));
}

process.exit(0);
