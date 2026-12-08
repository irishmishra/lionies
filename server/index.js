// Lionies — authoritative game server.
// Serves the client from /public and runs the simulation over WebSockets.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';

import {
  OBSTACLES, PLAYER, COMBAT, NET, WORLD, SPAWNS, PALETTE, rayBox, clamp,
} from '../shared/config.js';
import { stepPlayer } from '../shared/physics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = process.env.PORT || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';

  // /shared/* lives outside /public, so map it explicitly (single source of truth
  // for physics + level geometry between server and client)
  let filePath;
  if (urlPath.startsWith('/shared/')) {
    filePath = path.join(ROOT, path.normalize(urlPath));
  } else {
    filePath = path.join(PUBLIC, path.normalize(urlPath).replace(/^(\.\.[/\\])+/, ''));
  }
  if (!filePath.startsWith(ROOT)) { res.writeHead(403).end('forbidden'); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
});

const MAX_PLAYERS = 10;
const BOTS_TARGET = Number(process.env.BOTS ?? 4); // 0 disables bots (used by tests)
const MATCH_SCORE = 25;     // frags to win
const rooms = new Map();

const clampNum = (v, lo, hi, fb = 0) => (Number.isFinite(v) ? clamp(v, lo, hi) : fb);
const sanitizeName = (raw) =>
  String(raw || '').replace(/[^\w \-.]/g, '').slice(0, 14).trim() || 'Recruit';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeRoomCode() {
  let out = '';
  for (let i = 0; i < 5; i++) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return rooms.has(out) ? makeRoomCode() : out;
}

function makeRoom(id) {
  return {
    id,
    name: 'Lionies Arena',
    players: new Map(),
    score: 0,
    startedAt: Date.now(),
    lastTick: Date.now(),
  };
}

function makePlayer({ id, name, bot = false }) {
  const spawn = SPAWNS[Math.floor(Math.random() * SPAWNS.length)];
  return {
    id,
    name,
    bot,
    x: spawn.x, y: 0, z: spawn.z,
    vx: 0, vy: 0, vz: 0,
    grounded: true,
    yaw: 0, pitch: -0.12,
    hp: PLAYER.maxHp,
    alive: true,
    respawnAt: 0,
    lastFire: 0,
    mag: COMBAT.magSize,
    frags: 0,
    deaths: 0,
    color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
    input: { fwd: 0, right: 0, jump: false, sprint: false, yaw: 0 },
    // bot brain
    brain: {
      targetId: null,
      strafeDir: Math.random() < 0.5 ? -1 : 1,
      nextThink: 0,
      nextShot: 0,
      skill: 0.42 + Math.random() * 0.38,
    },
  };
}

function publicRoomState(room) {
  return {
    id: room.id,
    name: room.name,
    code: room.id,
    targetScore: MATCH_SCORE,
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, bot: p.bot, x: p.x, y: p.y, z: p.z,
      vx: p.vx, vz: p.vz, yaw: p.yaw, pitch: p.pitch,
      hp: p.hp, alive: p.alive, frags: p.frags, deaths: p.deaths, color: p.color,
    })),
  };
}

// --- combat ---------------------------------------------------------------

const HEAD_Y = PLAYER.eye;
const BODY_MID = 0.95;

function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r) {
  const ex = cx - ox, ey = cy - oy, ez = cz - oz;
  const t = ex * dx + ey * dy + ez * dz;
  if (t < 0) return Infinity;
  const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
  const d2 = (px - cx) ** 2 + (py - cy) ** 2 + (pz - cz) ** 2;
  if (d2 > r * r) return Infinity;
  return t - Math.sqrt(Math.max(0, r * r - d2));
}

function raycastWorld(ox, oy, oz, dx, dy, dz, ignoreId) {
  let best = { t: COMBAT.range, kind: 'sky', id: null };
  for (const b of OBSTACLES) {
    const t = rayBox(ox, oy, oz, dx, dy, dz, b);
    if (t < best.t && t >= 0) best = { t, kind: 'world', id: b.id };
  }
  return best;
}

function fireWeapon(room, shooter, origin, dir) {
  const now = Date.now();
  if (!shooter.alive) return;
  if (now - shooter.lastFire < COMBAT.fireDelayMs) return;
  if (shooter.mag <= 0) return;

  // anti-cheat: shot must originate near the shooter's own head
  const eyeX = shooter.x, eyeY = shooter.y + PLAYER.eye, eyeZ = shooter.z;
  const dist = Math.hypot(origin.x - eyeX, origin.y - eyeY, origin.z - eyeZ);
  if (dist > COMBAT.maxShootDistanceFromBody) return;

  shooter.lastFire = now;
  shooter.mag -= 1;

  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  const dx = dir.x / len, dy = dir.y / len, dz = dir.z / len;

  const worldHit = raycastWorld(eyeX, eyeY, eyeZ, dx, dy, dz);

  let victim = null;
  let hitT = worldHit.t;
  let headshot = false;

  for (const other of room.players.values()) {
    if (other.id === shooter.id || !other.alive) continue;
    const bodyT = raySphere(eyeX, eyeY, eyeZ, dx, dy, dz, other.x, other.y + BODY_MID, other.z, 0.62);
    const headT = raySphere(eyeX, eyeY, eyeZ, dx, dy, dz, other.x, other.y + HEAD_Y, other.z, 0.34);
    const t = Math.min(bodyT, headT);
    if (t < hitT && t < COMBAT.range) {
      hitT = t;
      victim = other;
      headshot = headT <= bodyT;
    }
  }

  const impact = {
    x: eyeX + dx * hitT, y: eyeY + dy * hitT, z: eyeZ + dz * hitT,
    nx: -dx, ny: -dy, nz: -dz,
  };

  const evt = {
    t: 'shot',
    id: shooter.id,
    from: { x: eyeX, y: eyeY, z: eyeZ },
    to: impact,
    hit: victim ? victim.id : null,
    headshot,
  };

  if (victim) {
    const scale = shooter.bot ? 0.3 : 1; // bots are training dummies, not executioners
    const dmg = Math.round(COMBAT.damage * (headshot ? COMBAT.headshotMultiplier : 1) * scale);
    victim.hp -= dmg;
    victim.lastDamagedBy = shooter.id;
    if (victim.hp <= 0) {
      victim.hp = 0;
      victim.alive = false;
      victim.deaths += 1;
      victim.respawnAt = now + PLAYER.respawnMs;
      shooter.frags += 1;
      io.to(room.id).emit('kill', {
        killer: shooter.id, victim: victim.id, headshot,
        killerName: shooter.name, victimName: victim.name,
      });
      if (shooter.frags >= MATCH_SCORE) {
        io.to(room.id).emit('matchEnd', { winner: shooter.id, winnerName: shooter.name });
        for (const p of room.players.values()) { p.frags = 0; p.deaths = 0; }
      }
    }
  }
  io.to(room.id).emit('shot', evt);
}

function respawnIfNeeded(room, p, now) {
  if (p.alive || now < p.respawnAt) return;
  const far = SPAWNS.map((s) => {
    let minD = Infinity;
    for (const o of room.players.values()) {
      if (o.id === p.id || !o.alive) continue;
      minD = Math.min(minD, Math.hypot(o.x - s.x, o.z - s.z));
    }
    return { s, d: minD };
  }).sort((a, b) => b.d - a.d)[0];

  p.x = far.s.x; p.z = far.s.z; p.y = 0;
  p.vx = p.vy = p.vz = 0;
  p.hp = PLAYER.maxHp;
  p.alive = true;
  p.grounded = true;
  p.mag = COMBAT.magSize;
}

// --- bots -----------------------------------------------------------------

function thinkBot(room, bot, now) {
  const b = bot.brain;
  if (!bot.alive) { bot.input = { fwd: 0, right: 0, jump: false, sprint: false, yaw: bot.yaw }; return; }

  if (now > b.nextThink) {
    b.nextThink = now + 400 + Math.random() * 500;
    let best = null, bestD = Infinity;
    for (const o of room.players.values()) {
      if (o.id === bot.id || !o.alive) continue;
      const d = Math.hypot(o.x - bot.x, o.z - bot.z);
      if (d < bestD) { bestD = d; best = o; }
    }
    b.targetId = best ? best.id : null;
    if (Math.random() < 0.35) b.strafeDir *= -1;
  }

  const target = b.targetId ? room.players.get(b.targetId) : null;
  if (!target || !target.alive) {
    // wander toward the middle
    const dx = -bot.x, dz = -bot.z;
    const yaw = Math.atan2(-dx, -dz);
    bot.input = { fwd: 1, right: 0, jump: false, sprint: false, yaw };
    bot.yaw = yaw;
    return;
  }

  const dx = target.x - bot.x, dz = target.z - bot.z;
  const dist = Math.hypot(dx, dz);
  const yawTo = Math.atan2(-dx, -dz);
  const aimY = target.y + 1.0 - (bot.y + PLAYER.eye);
  const pitchTo = Math.atan2(aimY, Math.max(0.2, dist));

  bot.yaw = lerpAngle(bot.yaw, yawTo, 0.22);
  bot.pitch = bot.pitch * 0.7 + clamp(pitchTo, -0.6, 0.6) * 0.3;

  const desired = dist > 16 ? 1 : dist < 7 ? -0.7 : 0.15;
  bot.input = {
    fwd: desired,
    right: b.strafeDir * (dist < 22 ? 0.8 : 0.25),
    jump: Math.random() < 0.01,
    sprint: dist > 20,
    yaw: bot.yaw,
  };

  // shoot with skill-based inaccuracy, only with line of sight
  if (now > b.nextShot && dist < 34) {
    const eye = { x: bot.x, y: bot.y + PLAYER.eye, z: bot.z };
    const dxn = target.x - eye.x;
    const dyn = (target.y + 1.0) - eye.y;
    const dzn = target.z - eye.z;
    const l = Math.hypot(dxn, dyn, dzn) || 1;
    const spread = (1 - b.skill) * 0.10;
    const dir = {
      x: dxn / l + (Math.random() - 0.5) * spread,
      y: dyn / l + (Math.random() - 0.5) * spread,
      z: dzn / l + (Math.random() - 0.5) * spread,
    };
    // simple LOS check
    const wall = raycastWorld(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, bot.id);
    const canSee = wall.kind === 'sky' || wall.t > dist - 1.2;
    if (canSee) {
      fireWeapon(room, bot, eye, dir);
      b.nextShot = now + 420 + (1 - b.skill) * 760 + Math.random() * 420;
    } else {
      b.nextShot = now + 260;
    }
  }
}

function lerpAngle(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

// --- main loop -------------------------------------------------------------

function manageBots(room) {
  if (BOTS_TARGET === 0) return;
  const humans = [...room.players.values()].filter((p) => !p.bot).length;
  if (humans === 0) return;
  const want = clamp(BOTS_TARGET + Math.max(0, humans - 2), 2, 8);
  const bots = [...room.players.values()].filter((p) => p.bot);
  if (bots.length < want) {
    const used = new Set([...room.players.values()].map((p) => p.name));
    const free = BOT_NAMES.filter((n) => !used.has(n));
    const botName = (free.length ? free : BOT_NAMES)[Math.floor(Math.random() * (free.length || BOT_NAMES.length))];
    const bot = makePlayer({ id: `bot-${Math.random().toString(36).slice(2, 8)}`, name: botName, bot: true });
    bot.createdAt = Date.now();
    room.players.set(bot.id, bot);
    io.to(room.id).emit('playerJoined', { id: bot.id, name: bot.name, bot: true });
  } else if (bots.length > want) {
    const drop = bots[bots.length - 1];
    room.players.delete(drop.id);
    io.to(room.id).emit('playerLeft', { id: drop.id });
  }
}

const BOT_NAMES = ['Kessel', 'Mox', 'Vexa', 'Rook', 'Talus', 'Juno', 'Brandt', 'Cyra', 'Onyx', 'Nadia'];

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.players.size === 0) { rooms.delete(room.id); continue; }
    const dtMs = Math.min(80, now - room.lastTick);
    room.lastTick = now;
    const dt = dtMs / 1000;

    for (const p of room.players.values()) {
      respawnIfNeeded(room, p, now);
      if (p.bot) thinkBot(room, p, now);
      if (p.alive) stepPlayer(p, p.input, dt);
      if (p.mag < COMBAT.magSize && now - p.lastFire > COMBAT.reloadMs) p.mag = COMBAT.magSize;
    }

    manageBots(room);

    io.to(room.id).emit('state', publicRoomState(room));
  }
}, NET.tickMs);

// --- socket handlers -------------------------------------------------------

io.on('connection', (socket) => {
  let roomId = null;

  socket.on('join', ({ name, room: wanted } = {}) => {
    const safeName = sanitizeName(name);

    // a room code in the invite link drops you in that exact match
    const code = String(wanted || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    let room = code ? rooms.get(code) : [...rooms.values()].find((r) => r.players.size < MAX_PLAYERS);
    if (!room) {
      const newCode = code || makeRoomCode();
      room = makeRoom(newCode);
      rooms.set(room.id, room);
    }
    if (room.players.size >= MAX_PLAYERS) {
      socket.emit('roomFull'); return;
    }

    roomId = room.id;
    const player = makePlayer({ id: socket.id, name: safeName });
    room.players.set(socket.id, player);
    socket.join(room.id);

    socket.emit('joined', {
      youId: socket.id,
      code: room.id,
      room: publicRoomState(room),
      tickMs: NET.tickMs,
      inputMs: NET.inputMs,
    });
    socket.to(room.id).emit('playerJoined', { id: player.id, name: player.name, bot: false });
  });

  socket.on('input', (payload) => {
    const room = rooms.get(roomId);
    const p = room?.players.get(socket.id);
    if (!p || !p.alive) return;
    const i = payload || {};
    p.input = {
      fwd: clampNum(i.fwd, -1, 1),
      right: clampNum(i.right, -1, 1),
      jump: !!i.jump,
      sprint: !!i.sprint,
      yaw: clampNum(i.yaw, -Math.PI * 4, Math.PI * 4, 0),
    };
    p.yaw = p.input.yaw;
    p.pitch = clampNum(i.pitch, -1.2, 1.2);
    // gentle anti-cheat against position spoofing: client may correct downward only
  });

  socket.on('shoot', (payload) => {
    const room = rooms.get(roomId);
    const p = room?.players.get(socket.id);
    if (!room || !p) return;
    const o = payload?.origin, d = payload?.dir;
    if (!o || !d) return;
    if (![o.x, o.y, o.z, d.x, d.y, d.z].every(Number.isFinite)) return;
    fireWeapon(room, p, o, d);
  });

  socket.on('chat', (msg) => {
    const room = rooms.get(roomId);
    const p = room?.players.get(socket.id);
    if (!room || !p) return;
    const text = String(msg || '').slice(0, 120).replace(/[<>]/g, '');
    if (!text.trim()) return;
    io.to(room.id).emit('chat', { name: p.name, text, id: p.id });
  });

  socket.on('disconnect', () => {
    const room = rooms.get(roomId);
    if (!room) return;
    room.players.delete(socket.id);
    io.to(room.id).emit('playerLeft', { id: socket.id });
    if (room.players.size === 0) rooms.delete(room.id);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Lionies arena live on http://0.0.0.0:${PORT}  (obstacles: ${OBSTACLES.length})`);
});
