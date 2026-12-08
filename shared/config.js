// Shared configuration + arena layout.
// Imported by BOTH the game server and the browser client, so there is exactly
// one source of truth for physics, combat numbers and the level geometry.

export const WORLD = { size: 92, wallHeight: 9 };

export const PLAYER = {
  radius: 0.42,
  height: 1.72,
  eye: 1.52,
  walkSpeed: 5.2,
  sprintSpeed: 8.4,
  airControl: 0.55,
  jumpSpeed: 6.6,
  gravity: 21,
  maxHp: 100,
  respawnMs: 2600,
};

export const COMBAT = {
  damage: 23,
  headshotMultiplier: 2.1,
  range: 150,
  fireDelayMs: 105,
  magSize: 30,
  reloadMs: 1250,
  maxShootDistanceFromBody: 9, // anti-cheat: camera origin must be near your body
};

export const NET = { tickMs: 50, inputMs: 50 };

export const PALETTE = [
  '#f8b400', '#ff6b6b', '#4ecdc4', '#a78bfa',
  '#f97316', '#38bdf8', '#84cc16', '#ec4899',
];

export const SPAWNS = [
  { x: 0, z: -32 }, { x: 0, z: 32 }, { x: -32, z: 0 }, { x: 32, z: 0 },
  { x: -18, z: -18 }, { x: 18, z: -18 }, { x: -18, z: 18 }, { x: 18, z: 18 },
];

function buildArena() {
  const boxes = [];
  const add = (x, z, w, h, d, tone = 0) => boxes.push({ x, z, w, h, d, tone });

  // Outer walls
  add(0, -46, 96, 9, 2, 2);
  add(0, 46, 96, 9, 2, 2);
  add(-46, 0, 2, 9, 96, 2);
  add(46, 0, 2, 9, 96, 2);

  // Corner compounds
  add(-30, -30, 10, 4.2, 4, 1); add(30, -30, 10, 4.2, 4, 1);
  add(-30, 30, 10, 4.2, 4, 1); add(30, 30, 10, 4.2, 4, 1);
  add(-30, -24, 4, 4.2, 10, 1); add(30, -24, 4, 4.2, 10, 1);
  add(-30, 24, 4, 4.2, 10, 1); add(30, 24, 4, 4.2, 10, 1);

  // Central block + surrounding walls
  add(0, 0, 9, 1.8, 9, 1);
  add(0, -7.6, 7, 3.4, 0.8, 0);
  add(0, 7.6, 7, 3.4, 0.8, 0);
  add(-7.6, 0, 0.8, 3.4, 7, 0);
  add(7.6, 0, 0.8, 3.4, 7, 0);

  // Jumpable crates
  add(-13.5, -13.5, 2.6, 0.9, 2.6, 1); add(13.5, -13.5, 2.6, 0.9, 2.6, 1);
  add(-13.5, 13.5, 2.6, 0.9, 2.6, 1); add(13.5, 13.5, 2.6, 0.9, 2.6, 1);

  // Shipping containers
  add(-22, 0, 3, 2.8, 9, 1); add(22, 0, 3, 2.8, 9, 1);
  add(0, -22, 9, 2.8, 3, 1); add(0, 22, 9, 2.8, 3, 1);

  // Long mid walls
  add(-34, -12, 1.2, 4.6, 14, 0); add(34, 12, 1.2, 4.6, 14, 0);
  add(-12, 34, 14, 4.6, 1.2, 0); add(12, -34, 14, 4.6, 1.2, 0);

  // Scattered low cover
  add(-18, -6, 2.2, 1.4, 2.2, 1); add(18, 6, 2.2, 1.4, 2.2, 1);
  add(6, -18, 2.2, 1.4, 2.2, 1); add(-6, 18, 2.2, 1.4, 2.2, 1);
  add(-38, 6, 2.6, 1.2, 6, 0); add(38, -6, 2.6, 1.2, 6, 0);

  return boxes.map((b, i) => ({
    ...b,
    id: i,
    minX: b.x - b.w / 2, maxX: b.x + b.w / 2,
    minZ: b.z - b.d / 2, maxZ: b.z + b.d / 2,
    minY: 0, maxY: b.h,
  }));
}

export const OBSTACLES = buildArena();

// ---- small shared math helpers -------------------------------------------

export function rayBox(ox, oy, oz, dx, dy, dz, box) {
  // slab method, returns distance to entry or Infinity
  let tmin = 0;
  let tmax = Infinity;
  const axes = [
    [ox, dx, box.minX, box.maxX],
    [oy, dy, box.minY, box.maxY],
    [oz, dz, box.minZ, box.maxZ],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < lo || o > hi) return Infinity;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return Infinity;
  }
  return tmin;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function pointInObstacle(x, y, z, margin = 0) {
  for (const b of OBSTACLES) {
    if (x > b.minX - margin && x < b.maxX + margin &&
        z > b.minZ - margin && z < b.maxZ + margin &&
        y > b.minY - margin && y < b.maxY + margin) return true;
  }
  return false;
}

export function groundHeightAt(x, z, obstacles = OBSTACLES) {
  let g = 0;
  for (const b of obstacles) {
    if (x > b.minX - 0.3 && x < b.maxX + 0.3 && z > b.minZ - 0.3 && z < b.maxZ + 0.3) {
      if (b.h > g) g = b.h;
    }
  }
  return g;
}
