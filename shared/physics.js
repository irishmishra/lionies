// Shared movement + collision solver. The server is authoritative; the client
// runs the exact same code locally for instant-feeling (client-side predicted) motion.
import { OBSTACLES, PLAYER, WORLD, clamp } from './config.js';

const HALF = WORLD.size / 2;

function circleVsBox(px, pz, r, b) {
  // returns {nx, nz, depth} push-out vector, or null
  const cx = clamp(px, b.minX, b.maxX);
  const cz = clamp(pz, b.minZ, b.maxZ);
  const dx = px - cx;
  const dz = pz - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 > r * r) return null;
  if (d2 > 1e-9) {
    const d = Math.sqrt(d2);
    return { nx: dx / d, nz: dz / d, depth: r - d };
  }
  // centre inside the box: push out along the shallowest axis
  const l = px - b.minX, rt = b.maxX - px, t = pz - b.minZ, bo = b.maxZ - pz;
  const m = Math.min(l, rt, t, bo);
  if (m === l) return { nx: -1, nz: 0, depth: l + r };
  if (m === rt) return { nx: 1, nz: 0, depth: rt + r };
  if (m === t) return { nx: 0, nz: -1, depth: t + r };
  return { nx: 0, nz: 1, depth: bo + r };
}

export function resolveCollisions(p) {
  const r = PLAYER.radius;
  const feet = p.y;
  const head = p.y + PLAYER.height;

  for (let iter = 0; iter < 2; iter++) {
    for (const b of OBSTACLES) {
      // only collide if our body vertically overlaps the box
      if (head <= b.minY + 0.001 || feet >= b.maxY - 0.001) continue;
      const hit = circleVsBox(p.x, p.z, r, b);
      if (!hit) continue;
      // standing on top of it? then don't treat it as a wall
      if (feet >= b.maxY - 0.12) continue;
      p.x += hit.nx * hit.depth;
      p.z += hit.nz * hit.depth;
      // kill inward velocity
      const vn = p.vx * hit.nx + p.vz * hit.nz;
      if (vn < 0) {
        p.vx -= vn * hit.nx;
        p.vz -= vn * hit.nz;
      }
    }
  }

  // arena bounds
  const lim = HALF - 2.2 - r;
  p.x = clamp(p.x, -lim, lim);
  p.z = clamp(p.z, -lim, lim);
}

export function floorUnder(p) {
  // highest surface below our feet (boxes we can stand on)
  let floor = 0;
  for (const b of OBSTACLES) {
    if (p.x > b.minX - 0.35 && p.x < b.maxX + 0.35 && p.z > b.minZ - 0.35 && p.z < b.maxZ + 0.35) {
      if (b.maxY <= p.y + 0.35 && b.maxY > floor) floor = b.maxY;
    }
  }
  return floor;
}

/**
 * Advance a player one step. `input` = { fwd, right, jump, sprint, yaw }
 * Works for both an authoritative server body and a predicted client body.
 */
export function stepPlayer(p, input, dt) {
  const speed = input.sprint ? PLAYER.sprintSpeed : PLAYER.walkSpeed;
  const grounded = p.grounded;

  // movement basis from yaw
  const sy = Math.sin(input.yaw);
  const cy = Math.cos(input.yaw);
  // forward is -Z when yaw = 0
  let wx = -sy * input.fwd + cy * input.right;
  let wz = -cy * input.fwd - sy * input.right;
  const len = Math.hypot(wx, wz);
  if (len > 1e-4) { wx /= len; wz /= len; }

  const accel = grounded ? 55 : 55 * PLAYER.airControl;
  const targetX = wx * speed;
  const targetZ = wz * speed;
  p.vx += (targetX - p.vx) * Math.min(1, accel * dt / speed);
  p.vz += (targetZ - p.vz) * Math.min(1, accel * dt / speed);

  if (grounded && input.jump && !p._jumpHeld) {
    p.vy = PLAYER.jumpSpeed;
    p.grounded = false;
  }
  p._jumpHeld = !!input.jump;

  p.vy -= PLAYER.gravity * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  p.z += p.vz * dt;

  resolveCollisions(p);

  const floor = floorUnder(p);
  if (p.y <= floor + 1e-4 && p.vy <= 0) {
    p.y = floor;
    p.vy = 0;
    p.grounded = true;
  } else {
    p.grounded = false;
  }
  if (p.y < -5) { p.y = 0; p.vy = 0; } // safety net
  return p;
}
