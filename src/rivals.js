// Rival drivers: five named personalities that react to the player, the road and the collapse.
import { HALF, GAPS, HOLES, COLS, RAMP_LEN, LEN, STAGE, curv, clamp, hash } from './trackdata.js';

export const RIVALS = [
  { name: 'VOLT', kind: 'BLOCKER', color: 0xffc400, accent: 0xfff07a, pace: 57.5, lead: 18, s: 15, lat: 3.6 },
  { name: 'BLAZE', kind: 'SHUNTER', color: 0xff4a12, accent: 0xffa050, pace: 58, lead: 60, s: 23, lat: -3.6 },
  { name: 'ION', kind: 'SPRINTER', color: 0x5dff2e, accent: 0xc8ff9a, pace: 59.5, lead: 190, s: 33, lat: 3.2 },
  { name: 'HEX', kind: 'BLOCKER', color: 0x12c8ff, accent: 0x8af4ff, pace: 58.5, lead: 125, s: 43, lat: -3.2 },
  { name: 'NOVA', kind: 'SPRINTER', color: 0xff1f86, accent: 0xff8ac4, pace: 60, lead: 250, s: 54, lat: 0 },
];

export function makeRival(d, i) {
  return {
    id: i, name: d.name, kind: d.kind, color: d.color, accent: d.accent, pace: d.pace, lead: d.lead,
    s: d.s, lat: d.lat, y: 0, vy: 0, speed: 34, latV: 0, slip: 0, airborne: false, airT: 0,
    alive: true, wrecked: false, out: '', outT: 0, shuntT: 0, shuntBy: false, cool: 1.5 + i * 0.4, attackT: 0, targetLat: d.lat,
    wob: hash(i * 7.3) * 6.28, boosting: false, drifting: false, braking: false, panic: 0, finishT: 0, spin: 0, spinV: 0,
  };
}

// Where should a car at (s, lat) be to survive what is ahead? Returns null when the road is clear.
export function hazardLat(s, lat, look) {
  const ramp = GAPS.find((g) => s < g.s0 && s >= g.s0 - look);
  for (const h of HOLES) {
    if (s > h.s1 || s < h.s0 - look) continue;
    if (ramp && ramp.s0 < h.s0) break;
    const a = COLS[h.col] - 2.0, b = COLS[h.col + 1] + 2.0;
    if (lat <= a || lat >= b) return { lat, d: h.s0 - s, ramp: false, hole: h };
    let t;
    if (h.col === 0) t = b + 0.3; else if (h.col === 2) t = a - 0.3; else t = lat < 0 ? a - 0.2 : b + 0.2;
    return { lat: t, d: h.s0 - s, ramp: false, hole: h };
  }
  if (ramp) return { lat: clamp(lat, ramp.lat - ramp.hw + 1.7, ramp.lat + ramp.hw - 1.7), d: ramp.s0 - RAMP_LEN - s, ramp: true };
  return null;
}

export function updateRival(r, sim, dt) {
  if (!Number.isFinite(dt) || dt <= 0) return;
  const p = sim.p, k = curv(r.s + 6), ds = r.s - p.s;
  r.cool -= dt;
  // --- pace ---
  let v = r.pace + STAGE.tune.rivalPace;
  if (r.kind === 'SPRINTER') v += Math.abs(k) < 0.0022 ? 4.5 : -9 * clamp(Math.abs(k) / 0.008, 0, 1);
  else v -= 3.5 * clamp(Math.abs(k) / 0.009, 0, 1);
  // Staggered field: each rival defends a lead that melts away over the run, so the hero
  // meets VOLT early and has to hunt NOVA down in the last sector.
  if (!sim.finished) v += clamp((r.lead * (1 - p.s / (LEN * 0.859375)) - 12 - ds) * 0.09, -9, 12);
  const wave = r.s - sim.collapseS;
  const closing = Math.max(0, sim.collapseV - r.speed);
  const panic = clamp((48 + closing * 0.8 - wave) / 40, 0, 1);
  r.panic += (panic - r.panic) * Math.min(1, dt * 5);
  v += r.panic * 11;
  if (r.panic > 0.45) v = Math.max(v, Math.min(81, sim.collapseV + 3));
  r.boosting = r.panic > 0.45 || (r.kind === 'SPRINTER' && Math.abs(k) < 0.0015 && Math.sin(sim.time * 0.7 + r.wob) > 0.55);

  // --- line choice by personality ---
  const hz = hazardLat(r.s, r.lat, Math.max(105, r.speed * 1.65));
  let t = clamp(k * 520, -4.2, 4.2) + Math.sin(sim.time * 0.45 + r.wob) * 1.6 + (r.id - 2) * 0.7;
  if (p.falling || sim.finished || r.airborne || r.shuntT > 0 || hz || r.panic > 0.45) r.attackT = 0;
  else if (r.kind === 'BLOCKER' && ds > 3 && ds < 46) t = p.lat + p.latV * 0.18;
  else if (r.kind === 'SHUNTER') {
    if (r.attackT <= 0 && Math.abs(ds) < 26) {
      v += clamp(-ds * 0.8, -9, 8);           // hang alongside
      const inside = p.lat > 0 ? -1 : 1;      // stay between the player and the centre line
      t = clamp(p.lat + inside * 3.1, -HALF + 1.4, HALF - 1.4);
      if (Math.abs(ds) < 4 && r.cool <= 0 && Math.abs(p.lat) > 2.2 && !p.airborne) { r.attackT = 0.55; r.cool = 3.2; sim.emit('attack', r); }
    }
    if (r.attackT > 0) {
      r.attackT = Math.max(0, r.attackT - dt);
      t = p.lat + Math.sign(p.lat - r.lat || 1) * 2.5;
    }
  }
  // --- survival overrides personality ---
  if (hz) {
    if (hz.ramp || Math.abs(hz.lat - r.lat) > 0.01) t = hz.lat;
    else if (hz.hole) { const a = COLS[hz.hole.col] - 2, b = COLS[hz.hole.col + 1] + 2; if (t > a && t < b) t = r.lat; else if (r.lat <= a) t = Math.min(t, a); else t = Math.max(t, b); }
    if (hz.ramp) v = Math.max(v, 53);
  }
  // don't stack on other rivals
  for (const o of sim.rivals) if (o !== r && o.alive) {
    const d = o.s - r.s, l = o.lat - r.lat;
    if (d > 0 && d < 12 && Math.abs(l) < 2.3 && !hz) t += l > 0 ? -2.6 : 2.6;
  }
  r.targetLat = clamp(t, -HALF + 1.3, HALF - 1.3);

  // --- integrate ---
  if (r.shuntT > 0) {
    r.shuntT -= dt; r.latV *= Math.exp(-dt * 0.9); v *= 0.86;
    r.slip += (Math.sign(r.latV) * 0.75 - r.slip) * Math.min(1, dt * 9);
  } else if (!r.airborne) {
    const max = r.attackT > 0 ? 13 : hz ? 11 : 7.5;
    const want = clamp((r.targetLat - r.lat) * 2.6, -max, max);
    r.latV += (want - r.latV) * Math.min(1, dt * 6);
    r.drifting = Math.abs(k) > 0.0055 && r.speed > 40;
    const sl = clamp(r.latV / 40, -0.2, 0.2) + (r.drifting ? Math.sign(k) * 0.3 : 0);
    r.slip += (sl - r.slip) * Math.min(1, dt * 5);
  }
  if (r.s > LEN + 60) v = Math.min(v, 34);
  r.braking = v < r.speed - 4;
  r.speed += clamp(v - r.speed, -20 * dt, (r.boosting ? 26 : 17) * dt);
}
