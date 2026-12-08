// Lionies — client. Third-person over-the-shoulder camera, predicted movement,
// interpolated remote players, and a fully procedural arena (no art assets).
import * as THREE from 'three';
import { OBSTACLES, PLAYER, COMBAT, NET, WORLD, PALETTE, pointInObstacle } from '/shared/config.js';
import { stepPlayer } from '/shared/physics.js';

/* ------------------------------------------------------------------ setup */
const socket = io({ transports: ['websocket', 'polling'] });

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.42;
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog('#16243a', 70, 165);

const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.1, 400);

// procedural dusk sky (canvas gradient mapped as the scene background)
(function sky() {
  const c = document.createElement('canvas');
  c.width = 8; c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#0a1424');
  grad.addColorStop(0.42, '#16304d');
  grad.addColorStop(0.62, '#3f5a72');
  grad.addColorStop(0.78, '#b98a4a');
  grad.addColorStop(1.0, '#2a2230');
  g.fillStyle = grad;
  g.fillRect(0, 0, 8, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = tex;
})();

/* ------------------------------------------------------------------ lights */
scene.add(new THREE.HemisphereLight('#cfe2ff', '#7a5b3a', 1.9));
scene.add(new THREE.AmbientLight('#a9bdd6', 0.7));
const sun = new THREE.DirectionalLight('#ffe2b6', 3.2);
sun.position.set(38, 62, 22);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const d = 60;
Object.assign(sun.shadow.camera, { left: -d, right: d, top: d, bottom: -d, near: 1, far: 200 });
sun.shadow.bias = -0.0006;
scene.add(sun);

const fill = new THREE.DirectionalLight('#6ea8ff', 0.9);
fill.position.set(-40, 30, -30);
scene.add(fill);

/* ------------------------------------------------------------------ arena */
const wallMeshes = [];

function buildArena() {
  // floor
  const floorGeo = new THREE.PlaneGeometry(WORLD.size + 8, WORLD.size + 8, 1, 1);
  const floorMat = new THREE.MeshStandardMaterial({ color: '#3a4b60', roughness: 0.9, metalness: 0.1 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  // grid
  const grid = new THREE.GridHelper(WORLD.size + 8, 50, '#587c9e', '#3a5570');
  grid.position.y = 0.01;
  grid.material.transparent = true;
  grid.material.opacity = 0.42;
  scene.add(grid);

  const toneColors = ['#7b90ab', '#93a7c0', '#647691'];

  for (const b of OBSTACLES) {
    const geo = new THREE.BoxGeometry(b.w, b.h, b.d);
    const mat = new THREE.MeshStandardMaterial({
      color: toneColors[b.tone] || '#39485c',
      roughness: 0.62,
      metalness: 0.22,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(b.x, b.h / 2, b.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    wallMeshes.push(mesh);

    // glowing top edge for readability
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({ color: '#a8c6e0', transparent: true, opacity: 0.28 })
    );
    edge.position.copy(mesh.position);
    scene.add(edge);
  }

  // spawn pads
  for (const s of [{ x: 0, z: -32 }, { x: 0, z: 32 }, { x: -32, z: 0 }, { x: 32, z: 0 }]) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.1, 1.45, 28),
      new THREE.MeshBasicMaterial({ color: '#f8b400', transparent: true, opacity: 0.4, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(s.x, 0.02, s.z);
    scene.add(ring);
  }
}
buildArena();

/* -------------------------------------------------------------- characters */
function makeNameSprite(text, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 30px ui-sans-serif, system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(0,0,0,.75)';
  g.strokeText(text, 128, 34);
  g.fillStyle = color;
  g.fillText(text, 128, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sprite.scale.set(2.4, 0.6, 1);
  sprite.renderOrder = 10;
  return sprite;
}

const avatarGeo = {
  torso: new THREE.CapsuleGeometry(0.36, 0.62, 6, 12),
  head: new THREE.SphereGeometry(0.27, 16, 12),
  visor: new THREE.BoxGeometry(0.34, 0.12, 0.06),
  legs: new THREE.CapsuleGeometry(0.13, 0.5, 4, 8),
  gun: new THREE.BoxGeometry(0.1, 0.12, 0.78),
};

function makeAvatar(p) {
  const root = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.55, metalness: 0.25, emissive: p.color, emissiveIntensity: 0.12 });
  const darkMat = new THREE.MeshStandardMaterial({ color: '#1d2632', roughness: 0.7, metalness: 0.3 });

  const torso = new THREE.Mesh(avatarGeo.torso, bodyMat);
  torso.position.y = 1.06;
  torso.castShadow = true;
  root.add(torso);

  const head = new THREE.Mesh(avatarGeo.head, darkMat);
  head.position.y = 1.62;
  head.castShadow = true;
  root.add(head);

  const visor = new THREE.Mesh(avatarGeo.visor, new THREE.MeshBasicMaterial({ color: p.color }));
  visor.position.set(0, 1.64, -0.24);
  root.add(visor);

  const legL = new THREE.Mesh(avatarGeo.legs, darkMat);
  legL.position.set(-0.16, 0.4, 0);
  const legR = legL.clone();
  legR.position.x = 0.16;
  legL.castShadow = legR.castShadow = true;
  root.add(legL, legR);

  const gun = new THREE.Mesh(avatarGeo.gun, darkMat);
  gun.position.set(0.3, 1.12, -0.42);
  gun.castShadow = true;
  root.add(gun);

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0, -0.46);
  gun.add(muzzle);

  const plate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.66, 0.05),
    new THREE.MeshBasicMaterial({ color: '#0c0f14', transparent: true, opacity: 0.7 })
  );
  plate.position.set(0, 2.02, 0);
  plate.renderOrder = 9;
  root.add(plate);

  const nameplate = makeNameSprite(p.name, p.id === myId ? '#f8b400' : '#e9eef5');
  nameplate.position.y = 2.05;
  root.add(nameplate);

  const flash = new THREE.PointLight('#ffcf6b', 0, 7, 2);
  flash.position.set(0.3, 1.12, -0.9);
  root.add(flash);

  return { root, torso, head, legL, legR, gun, muzzle, flash, nameplate, plate };
}

/* ------------------------------------------------------------------ effects */
const tracers = [];
const floaters = [];
const sparks = [];
const decals = [];

function spawnTracer(from, to, color = '#ffe9a8') {
  const geo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(from.x, from.y, from.z),
    new THREE.Vector3(to.x, to.y, to.z),
  ]);
  const line = new THREE.Line(geo, new THREE.LineBasicMaterial({
    color, transparent: true, opacity: 0.9, linewidth: 2, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  scene.add(line);
  tracers.push({ line, life: 0.09, max: 0.09 });
}

function spawnImpact(p, normal, color = '#ffd27a') {
  const count = 12;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  const vel = [];
  for (let i = 0; i < count; i++) {
    pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
    vel.push(new THREE.Vector3(
      normal.x + (Math.random() - 0.5) * 1.4,
      normal.y + Math.random() * 1.4,
      normal.z + (Math.random() - 0.5) * 1.4
    ).multiplyScalar(2 + Math.random() * 4));
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({
    color, size: 0.16, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  scene.add(pts);
  sparks.push({ pts, vel, life: 0.45, max: 0.45 });

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.04, 0.12, 12),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false })
  );
  ring.position.set(p.x + normal.x * 0.02, p.y + normal.y * 0.02, p.z + normal.z * 0.02);
  ring.lookAt(p.x + normal.x, p.y + normal.y, p.z + normal.z);
  scene.add(ring);
  decals.push({ mesh: ring, life: 0.3, max: 0.3 });
}

function spawnDamageNumber(worldPos, amount, headshot) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 64;
  const g = c.getContext('2d');
  g.font = '900 42px ui-sans-serif, system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 7; g.strokeStyle = 'rgba(0,0,0,.8)';
  g.strokeText(amount, 64, 32);
  g.fillStyle = headshot ? '#ffd24a' : '#ffffff';
  g.fillText(amount, 64, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sp.scale.set(0.9, 0.45, 1);
  sp.position.set(worldPos.x, worldPos.y + 0.4, worldPos.z);
  sp.renderOrder = 20;
  scene.add(sp);
  floaters.push({ sp, life: 0.75, max: 0.75, vy: 1.6 });
}

function updateEffects(dt) {
  for (let i = tracers.length - 1; i >= 0; i--) {
    const t = tracers[i];
    t.life -= dt;
    t.line.material.opacity = Math.max(0, t.life / t.max) * 0.9;
    if (t.life <= 0) { scene.remove(t.line); t.line.geometry.dispose(); t.line.material.dispose(); tracers.splice(i, 1); }
  }
  for (let i = sparks.length - 1; i >= 0; i--) {
    const s = sparks[i];
    s.life -= dt;
    const arr = s.pts.geometry.attributes.position.array;
    for (let k = 0; k < s.vel.length; k++) {
      s.vel[k].y -= 9 * dt;
      arr[k * 3] += s.vel[k].x * dt;
      arr[k * 3 + 1] += s.vel[k].y * dt;
      arr[k * 3 + 2] += s.vel[k].z * dt;
    }
    s.pts.geometry.attributes.position.needsUpdate = true;
    s.pts.material.opacity = Math.max(0, s.life / s.max);
    if (s.life <= 0) { scene.remove(s.pts); s.pts.geometry.dispose(); s.pts.material.dispose(); sparks.splice(i, 1); }
  }
  for (let i = floaters.length - 1; i >= 0; i--) {
    const f = floaters[i];
    f.life -= dt;
    f.sp.position.y += f.vy * dt;
    f.vy *= 0.94;
    const k = Math.max(0, f.life / f.max);
    f.sp.material.opacity = k;
    f.sp.scale.setScalar(0.9 + (1 - k) * 0.35);
    if (f.life <= 0) { scene.remove(f.sp); f.sp.material.map.dispose(); f.sp.material.dispose(); floaters.splice(i, 1); }
  }
  for (let i = decals.length - 1; i >= 0; i--) {
    const dd = decals[i];
    dd.life -= dt;
    const k = dd.life / dd.max;
    dd.mesh.scale.setScalar(1 + (1 - k) * 2.4);
    dd.mesh.material.opacity = k * 0.9;
    if (dd.life <= 0) { scene.remove(dd.mesh); dd.mesh.geometry.dispose(); dd.mesh.material.dispose(); decals.splice(i, 1); }
  }
}

/* ------------------------------------------------------------------ audio */
let actx = null;
function audio() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  return actx;
}
function noiseBurst({ dur = 0.12, freq = 900, gain = 0.16, type = 'lowpass', q = 1 } = {}) {
  try {
    const ctx = audio();
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(f).connect(g).connect(ctx.destination);
    src.start();
  } catch { /* ignore */ }
}
function beep(freq = 880, dur = 0.06, gain = 0.06, type = 'sine') {
  try {
    const ctx = audio();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + dur);
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ state */
let myId = null;
let joined = false;
let me = null;
const enemies = new Map();     // id -> { avatar, target:{x,y,z,yaw,pitch}, hp, alive, ... }
let selfAvatar = null;         // our own third-person body
const otherStates = new Map(); // id -> latest server player object
let roomTarget = 25;
let roomCode = '—';
const obstaclesForRay = OBSTACLES;

const local = {
  x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, grounded: true,
  yaw: 0, pitch: -0.1,
};

const keys = new Set();
let pointerLocked = false;
let firing = false;
let lastShotAt = 0;
let mag = COMBAT.magSize;
let reloadingUntil = 0;
let hp = PLAYER.maxHp;
let alive = true;
let respawnAt = 0;
let chatOpen = false;
const sentInputAt = { t: 0 };
let camDist = 5.0;

const SENS = 0.0021;

/* --------------------------------------------------------------- DOM refs */
const $ = (id) => document.getElementById(id);
const el = {
  hud: $('hud'), start: $('start'), over: $('over'),
  name: $('playerName'), play: $('playBtn'), status: $('status'),
  roomInput: $('roomCode'), roomLabel: $('roomCodeLabel'), copyLink: $('copyLink'),
  hpFill: $('hpFill'), hpNum: $('hpNum'), magNum: $('magNum'), ammo: $('ammo'),
  reloadTag: $('reloadTag'), sbRows: $('sbRows'), feed: $('feed'), chatlog: $('chatlog'),
  chatwrap: $('chatwrap'), chatInput: $('chatInput'),
  dead: $('dead'), respawnIn: $('respawnIn'),
  hitmarker: $('hitmarker'), target: $('target'),
  overWho: $('overWho'), overCode: $('overCode'), overFrags: $('overFrags'), overDeaths: $('overDeaths'), again: $('againBtn'),
};

// deep link: ?room=CODE pre-fills the invite code
const urlRoom = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
if (urlRoom) el.roomInput.value = urlRoom;

el.name.value = localStorage.getItem('lionies-name') || '';
if (!el.name.value) el.name.value = 'Lion' + Math.floor(1000 + Math.random() * 9000);

/* --------------------------------------------------------------- join flow */
el.play.addEventListener('click', doJoin);
el.name.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
el.again.addEventListener('click', () => { el.over.classList.add('hide'); socket.emit('join', { name: el.name.value }); });

el.copyLink.addEventListener('click', async (e) => {
  e.stopPropagation();
  const url = new URL(location.href);
  url.searchParams.set('room', roomCode);
  const link = url.toString();
  try {
    await navigator.clipboard.writeText(link);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = link; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
  const prev = el.copyLink.textContent;
  el.copyLink.textContent = 'link copied ✓';
  setTimeout(() => { el.copyLink.textContent = prev; }, 1600);
});

function doJoin() {
  const name = (el.name.value || '').trim().slice(0, 14) || 'Recruit';
  localStorage.setItem('lionies-name', name);
  el.status.textContent = 'CONNECTING…';
  const code = (el.roomInput.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  socket.emit('join', { name, room: code || undefined });
}

socket.on('connect', () => {
  if (el.status.textContent === 'CONNECTING…') el.status.textContent = 'READY';
});

socket.on('joined', ({ youId, code, room }) => {
  myId = youId;
  roomCode = code || room.code || '—';
  el.roomLabel.textContent = roomCode;
  try {
    const url = new URL(location.href);
    url.searchParams.set('room', roomCode);
    history.replaceState(null, '', url);
  } catch { /* ignore */ }
  joined = true;
  roomTarget = room.targetScore;
  el.target.textContent = roomTarget;
  el.start.classList.add('hide');
  el.hud.classList.add('on');
  el.status.textContent = '';
  const selfState = room.players.find((p) => p.id === myId);
  resetLocalFromServer(selfState);
  selfAvatar = makeAvatar({ ...(selfState || { name: el.name.value }), id: myId, color: '#f8b400' });
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.5, 0.62, 32),
    new THREE.MeshBasicMaterial({ color: '#f8b400', transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.03;
  selfAvatar.root.add(ring);
  selfAvatar.nameplate.visible = false;
  selfAvatar.plate.visible = false;
  scene.add(selfAvatar.root);
  requestLock();
  addChat({ name: 'System', text: 'Welcome to the arena — first to ' + roomTarget + ' frags wins.' });
  beep(660, 0.1, 0.05);
});

socket.on('roomFull', () => { el.status.textContent = 'ARENA FULL — TRY AGAIN'; });

socket.on('state', (room) => {
  if (!joined) return;
  otherStates.clear();
  for (const p of room.players) {
    otherStates.set(p.id, p);
    if (p.id === myId) {
      // reconcile own body
      const dx = p.x - local.x, dz = p.z - local.z, dy = p.y - local.y;
      const err = Math.hypot(dx, dz);
      if (err > 1.6 || Math.abs(dy) > 2.2 || !p.alive) {
        local.x = p.x; local.y = p.y; local.z = p.z;
        local.vx = p.vx; local.vz = p.vz;
      } else {
        local.x += dx * 0.22; local.z += dz * 0.22; local.y += dy * 0.22;
      }
      if (p.alive !== alive) {
        alive = p.alive;
        if (alive) { hp = PLAYER.maxHp; mag = COMBAT.magSize; el.dead.classList.remove('on'); }
      }
      hp = p.hp;
      if (!p.alive) respawnAt = Date.now() + (p.respawnAt ? Math.max(0, p.respawnAt - Date.now()) : PLAYER.respawnMs);
    }
  }
  updateScoreboard(room.players);
  for (const p of room.players) {
    if (p.id === myId) continue;
    if (!enemies.has(p.id)) {
      enemies.set(p.id, {
        avatar: makeAvatar(p),
        target: { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch },
        alive: p.alive, hp: p.hp, name: p.name, bot: p.bot,
      });
      scene.add(enemies.get(p.id).avatar.root);
    }
    const e = enemies.get(p.id);
    e.target = { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch };
    if (e.alive !== p.alive) {
      e.alive = p.alive;
      e.avatar.root.visible = p.alive;
    }
    e.hp = p.hp;
    e.name = p.name;
  }
  // drop players that left
  for (const [id, e] of enemies) {
    if (!otherStates.has(id)) {
      scene.remove(e.avatar.root);
      disposeTree(e.avatar.root);
      enemies.delete(id);
    }
  }
});

socket.on('playerJoined', ({ name, bot }) => {
  if (!bot) addChat({ name: 'System', text: `${name} joined the arena.` });
});
socket.on('playerLeft', ({ id }) => {
  const e = enemies.get(id);
  if (e) { addChat({ name: 'System', text: `${e.name} left the arena.` }); }
});

socket.on('shot', (evt) => {
  const from = evt.from;
  // draw the tracer from the shooter's gun/muzzle toward the impact
  let origin = from;
  const av = enemies.get(evt.id);
  if (evt.id === myId) {
    origin = { x: local.x + Math.cos(local.yaw) * 0.3, y: local.y + 1.15, z: local.z - Math.sin(local.yaw) * 0.3 };
    beep(320 + Math.random() * 60, 0.05, 0.04, 'square');
    noiseBurst({ dur: 0.09, freq: 1600, gain: 0.09 });
  } else if (av) {
    const m = new THREE.Vector3();
    av.avatar.muzzle.getWorldPosition(m);
    origin = { x: m.x, y: m.y, z: m.z };
    const dist = Math.hypot(m.x - camera.position.x, m.z - camera.position.z);
    noiseBurst({ dur: 0.1, freq: 1100, gain: Math.max(0.01, 0.06 - dist * 0.0015) });
    av.avatar.flash.intensity = 2.6;
  }
  spawnTracer(origin, evt.to, evt.hit ? '#ffb4b4' : '#ffe9a8');
  spawnImpact(evt.to, { x: evt.to.nx ?? 0, y: evt.to.ny ?? 1, z: evt.to.nz ?? 0 },
    evt.hit ? '#ff8b8b' : '#ffd27a');

  if (evt.id === myId && evt.hit) {
    const victim = enemies.get(evt.hit);
    const dmg = Math.round((evt.headshot ? 23 * 2.1 : 23));
    if (victim) spawnDamageNumber({ x: victim.avatar.root.position.x, y: victim.avatar.root.position.y + 1.2, z: victim.avatar.root.position.z }, dmg, evt.headshot);
  }
  if (evt.hit === myId) {
    flashDamage();
    el.hitmarker.classList.remove('show');
    void el.hitmarker.offsetWidth;
    el.hitmarker.classList.add('show');
    beep(1200, 0.05, 0.05, 'triangle');
  } else if (evt.id === myId && evt.hit) {
    el.hitmarker.classList.remove('show');
    void el.hitmarker.offsetWidth;
    el.hitmarker.classList.add('show');
    beep(evt.headshot ? 1500 : 1000, 0.05, 0.06, 'triangle');
  }
});

socket.on('kill', ({ killer, victim, killerName, victimName, headshot }) => {
  const item = document.createElement('div');
  item.className = 'feed-item';
  item.innerHTML = `<span class="k">${esc(killerName)}</span> <span style="color:#7c8a9c">eliminated</span> <span class="v">${esc(victimName)}</span>${headshot ? '<span class="hs">HEADSHOT</span>' : ''}`;
  el.feed.appendChild(item);
  setTimeout(() => { item.style.opacity = '0'; item.style.transition = 'opacity .4s'; }, 4200);
  setTimeout(() => item.remove(), 4800);
  while (el.feed.children.length > 5) el.feed.firstChild.remove();
  if (victim === myId) {
    el.dead.classList.add('on');
    noiseBurst({ dur: 0.3, freq: 300, gain: 0.12 });
  }
  if (killer === myId) { beep(720, 0.09, 0.07); beep(1080, 0.09, 0.05); }
});

socket.on('matchEnd', ({ winner, winnerName }) => {
  el.overWho.textContent = `${winnerName} wins the arena`;
  el.overCode.textContent = roomCode;
  el.overFrags.textContent = otherStates.get(myId)?.frags ?? 0;
  el.overDeaths.textContent = otherStates.get(myId)?.deaths ?? 0;
  el.over.classList.remove('hide');
  document.exitPointerLock?.();
});

socket.on('chat', ({ name, text, id }) => addChat({ name, text, id }));

/* ---------------------------------------------------------------- helpers */
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function resetLocalFromServer(p) {
  if (!p) return;
  local.x = p.x; local.y = p.y; local.z = p.z;
  local.vx = p.vx || 0; local.vz = p.vz || 0;
  hp = p.hp; alive = p.alive;
}

function updateScoreboard(players) {
  const sorted = [...players].sort((a, b) => b.frags - a.frags || a.deaths - b.deaths);
  el.sbRows.innerHTML = sorted.slice(0, 8).map((p) =>
    `<div class="row${p.id === myId ? ' me' : ''}"><span class="nm">${esc(p.name)}${p.bot ? ' <span style="opacity:.45">bot</span>' : ''}</span><span class="fr">${p.frags}</span></div>`
  ).join('');
}

const chatLines = [];
function addChat({ name, text, id }) {
  chatLines.push({ name, text, id });
  if (chatLines.length > 6) chatLines.shift();
  el.chatlog.innerHTML = chatLines.map((c) =>
    `<div><b>${esc(c.name)}:</b> ${esc(c.text)}</div>`
  ).join('');
}

function flashDamage() {
  document.body.animate?.(
    [{ boxShadow: 'inset 0 0 160px 40px rgba(255,40,40,.55)' }, { boxShadow: 'inset 0 0 0 0 rgba(255,40,40,0)' }],
    { duration: 420, easing: 'ease-out' }
  );
}

function disposeTree(obj) {
  obj.traverse?.((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
      else o.material.dispose();
    }
  });
}

/* ---------------------------------------------------------------- controls */
const canvas = renderer.domElement;

function requestLock() {
  canvas.requestPointerLock?.();
}

canvas.addEventListener('click', () => { if (joined && !chatOpen) requestLock(); });

document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === canvas;
  firing = false;
});

document.addEventListener('mousemove', (e) => {
  if (!pointerLocked) return;
  local.yaw -= e.movementX * SENS;
  local.pitch -= e.movementY * SENS;
  local.pitch = Math.max(-0.85, Math.min(0.72, local.pitch));
});

document.addEventListener('mousedown', (e) => {
  if (e.button === 0 && pointerLocked) firing = true;
});
document.addEventListener('mouseup', (e) => { if (e.button === 0) firing = false; });

addEventListener('keydown', (e) => {
  if (chatOpen) {
    if (e.key === 'Escape') closeChat();
    return;
  }
  if (e.code === 'KeyT' && joined) { openChat(); e.preventDefault(); return; }
  keys.add(e.code);
  if (e.code === 'KeyR') startReload();
  if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
});

addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); firing = false; });
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

function openChat() {
  chatOpen = true;
  el.chatwrap.classList.add('on');
  el.chatInput.value = '';
  el.chatInput.focus();
  document.exitPointerLock?.();
}
function closeChat() {
  chatOpen = false;
  el.chatwrap.classList.remove('on');
  el.chatInput.blur();
}
el.chatInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    const v = el.chatInput.value.trim();
    if (v) socket.emit('chat', v);
    closeChat();
    requestLock();
  } else if (e.key === 'Escape') {
    closeChat();
    requestLock();
  }
});

function startReload() {
  if (reloadingUntil > Date.now()) return;
  if (mag >= COMBAT.magSize) return;
  reloadingUntil = Date.now() + COMBAT.reloadMs;
  el.reloadTag.style.opacity = '1';
  beep(430, 0.05, 0.04, 'square');
  setTimeout(() => { mag = COMBAT.magSize; el.reloadTag.style.opacity = '0'; }, COMBAT.reloadMs);
}

/* -------------------------------------------------------------- input send */
function readInput() {
  const fwd = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  const right = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  return {
    fwd, right,
    jump: keys.has('Space'),
    sprint: keys.has('ShiftLeft') || keys.has('ShiftRight'),
    yaw: local.yaw,
    pitch: local.pitch,
  };
}

/* ------------------------------------------------------------------- shoot */
const raycaster = new THREE.Raycaster();

function tryShoot() {
  const now = performance.now();
  if (!alive || reloadingUntil > Date.now()) return;
  if (now - lastShotAt < COMBAT.fireDelayMs) return;
  if (mag <= 0) { startReload(); return; }
  lastShotAt = now;
  mag -= 1;

  // aim direction = camera forward (crosshair at screen centre)
  const aim = aimVector();
  const origin = { x: local.x, y: local.y + PLAYER.eye, z: local.z };
  socket.emit('shoot', {
    origin,
    dir: { x: aim.x, y: aim.y, z: aim.z },
  });

  // local recoil kick + muzzle flash
  local.pitch = Math.min(0.72, local.pitch + 0.004 + Math.random() * 0.003);
  if (selfAvatar) selfAvatar.flash.intensity = 3.2;
}

/* ------------------------------------------------------------------- loop */
const camDesired = new THREE.Vector3();

// Orbital third-person camera. Its forward axis is exactly the aim axis, so the
// centre crosshair always points where the server-side hitscan goes.
const SHOULDER = 1.05;
const PIVOT_Y = 1.66;

function camOrbitOrigin() {
  // pivot: just above the player's head, offset to the right shoulder
  const sy = Math.sin(local.yaw), cy = Math.cos(local.yaw);
  return new THREE.Vector3(
    local.x + cy * SHOULDER,
    local.y + PIVOT_Y,
    local.z - sy * SHOULDER
  );
}

function aimVector() {
  const cp = Math.cos(local.pitch), sp = Math.sin(local.pitch);
  return new THREE.Vector3(
    -Math.sin(local.yaw) * cp,
    sp,
    -Math.cos(local.yaw) * cp
  );
}

function updateCamera(dt) {
  const pivot = camOrbitOrigin();
  const aim = aimVector();

  // pull the camera back along -aim, marching forward until we'd enter geometry.
  // (marching beats a single raycast: it also catches the camera ending up *inside* a box)
  let dist = camDist;
  const back = aim.clone().negate();
  const steps = 18;
  for (let i = 1; i <= steps; i++) {
    const d = (camDist * i) / steps;
    const px = pivot.x + back.x * d;
    const py = pivot.y + back.y * d;
    const pz = pivot.z + back.z * d;
    if (pointInObstacle(px, py, pz, 0.42) || py < 0.35) { dist = Math.max(1.9, d - camDist / steps); break; }
  }

  // camera sits exactly opposite the aim axis, so the screen-centre crosshair and
  // the server-side hitscan ray are the same line
  camDesired.copy(pivot).addScaledVector(aim, -dist);
  if (camDesired.y < 0.55) camDesired.y = 0.55;

  const k = 1 - Math.pow(0.0000012, dt);
  camera.position.lerp(camDesired, Math.min(1, k));

  camera.up.set(0, 1, 0);
  camera.lookAt(pivot.x + aim.x * 20, pivot.y + aim.y * 20, pivot.z + aim.z * 20);
}

let last = performance.now();
let inputAccum = 0;
let deadTick = 0;

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (joined) {
    const input = readInput();

    if (alive) {
      stepPlayer(local, input, dt);
      if (firing && pointerLocked && !chatOpen) tryShoot();
    }

    // send input at a fixed rate
    inputAccum += dt * 1000;
    if (inputAccum >= NET.inputMs) {
      inputAccum = 0;
      socket.emit('input', input);
    }

    // interpolate remote avatars
    for (const [id, e] of enemies) {
      const t = e.target;
      const k = 1 - Math.pow(0.0015, dt);
      e.avatar.root.position.x += (t.x - e.avatar.root.position.x) * k;
      e.avatar.root.position.y += (t.y - e.avatar.root.position.y) * k;
      e.avatar.root.position.z += (t.z - e.avatar.root.position.z) * k;

      let dyaw = t.yaw - e.avatar.root.rotation.y;
      dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
      e.avatar.root.rotation.y += dyaw * k;
      e.avatar.gun.rotation.x = -t.pitch * 0.7;

      // simple run bob based on speed
      const spd = Math.hypot(t.x - e.avatar.root.position.x, t.z - e.avatar.root.position.z);
      const phase = (now / 130) % (Math.PI * 2);
      const swing = Math.min(0.5, spd * 3) * Math.sin(phase);
      e.avatar.legL.rotation.x = swing;
      e.avatar.legR.rotation.x = -swing;

      e.avatar.flash.intensity *= Math.pow(0.02, dt);
      // hp bar above head
      e.avatar.plate.visible = e.alive && e.hp < PLAYER.maxHp;
    }

    // own avatar follows the predicted body exactly (no interpolation lag)
    if (selfAvatar) {
      selfAvatar.root.position.set(local.x, local.y, local.z);
      selfAvatar.root.rotation.y = local.yaw;
      selfAvatar.root.visible = alive;
      selfAvatar.gun.rotation.x = -local.pitch * 0.7;
      const ownSpeed = Math.hypot(local.vx, local.vz);
      const ownPhase = (now / 110) % (Math.PI * 2);
      const ownSwing = Math.min(0.55, ownSpeed * 0.09) * Math.sin(ownPhase);
      selfAvatar.legL.rotation.x = ownSwing;
      selfAvatar.legR.rotation.x = -ownSwing;
      selfAvatar.flash.intensity *= Math.pow(0.02, dt);
      // if the camera got pushed in close, fade the body out instead of blocking the view
      const camDistNow = camera.position.distanceTo(selfAvatar.root.position);
      const wantOpacity = camDistNow < 2.6 ? 0.12 : camDistNow < 3.4 ? 0.6 : 1;
      for (const m of [selfAvatar.torso.material, selfAvatar.head.material, selfAvatar.gun.material]) {
        if (m.userData.baseOpacity === undefined) {
          m.userData.baseOpacity = m.opacity ?? 1;
          m.transparent = true;
        }
        m.opacity += (wantOpacity * m.userData.baseOpacity - m.opacity) * Math.min(1, dt * 10);
      }
    }

    updateCamera(dt);
    updateEffects(dt);

    // ammo auto-reload
    if (mag === 0 && reloadingUntil < Date.now()) startReload();

    // HUD
    el.hpNum.innerHTML = `${Math.round(hp)}<small>HP</small>`;
    el.hpFill.style.width = Math.max(0, (hp / PLAYER.maxHp) * 100) + '%';
    el.hpFill.classList.toggle('low', hp <= 35);
    el.magNum.textContent = mag;
    el.ammo.classList.toggle('reloading', reloadingUntil > Date.now());

    if (!alive) {
      const left = Math.max(0, (respawnAt - Date.now()) / 1000);
      el.respawnIn.textContent = left > 0 ? `respawning in ${left.toFixed(1)}s` : 'respawning…';
    }
  }

  renderer.render(scene, camera);
  requestAnimationFrame(frame);

// tiny debug hook (useful for automated tests / tuning)
window.__dbg = () => ({
  yaw: +local.yaw.toFixed(3), pitch: +local.pitch.toFixed(3),
  pos: [+local.x.toFixed(2), +local.y.toFixed(2), +local.z.toFixed(2)],
  cam: [+camera.position.x.toFixed(2), +camera.position.y.toFixed(2), +camera.position.z.toFixed(2)],
  grounded: local.grounded, alive, hp, mag,
});
}
requestAnimationFrame(frame);
