// Deterministic fixed-step race simulation: hero handling, drift/boost/draft, jumps,
// contact + takedowns, collapse wave, sectors and ghosts. Emits events; knows nothing about rendering.
import { LEN, HALF, GAPS, HOLES, COLS, HOLE_DROP, SECTORS, STAGE, curv, clamp, sectorAt, rampHeight, rampSlope } from './trackdata.js';
import { RIVALS, makeRival, updateRival, hazardLat } from './rivals.js';

export const STEP = 1 / 120;
export const VMAX = 60, VBOOST = 82, GRAV = 25, WALL = HALF - 1.12;
export const TIERS = [0.55, 1.25, 2.15];            // drift charge needed for tier 1/2/3
const TIER_BURST = [0, 0.65, 1.05, 1.6], TIER_FILL = [0, 0.1, 0.18, 0.3];
// Per-stage feel (grip, slide, top speed, wave pace, medal times) lives in stages.js; canyon is the original tuning.
// Sector medal times (s): [gold, silver, bronze]
export const MEDAL_TIMES = [[15.6, 17.4, 20.5], [15.6, 16.9, 19.5], [15.8, 17.1, 19.8]];
export const medalFor = (i, t) => { const m = (STAGE.tune.medals || MEDAL_TIMES)[i]; return t <= m[0] ? 3 : t <= m[1] ? 2 : t <= m[2] ? 1 : 0; };
export const GHOST_DT = 0.1;

export const newInput = () => ({ steer: 0, gas: false, brake: false, drift: false, boost: false });

function finiteFields(obj) {
  for (const key in obj) if (typeof obj[key] === 'number' && !Number.isFinite(obj[key])) return false;
  return true;
}

export class Sim {
  constructor(opts = {}) { this.onEvent = opts.onEvent || null; this.noRivals = !!opts.noRivals; this.reset(); }
  emit(type, data) { if (this.onEvent) this.onEvent(type, data); }

  reset(attract = false) {
    this.attract = attract;
    this.time = 0; this.acc = 0;
    this.collapseS = attract ? -46 : -72; this.collapseV = STAGE.tune.wave[0];
    this.over = false; this.finished = false; this.cause = ''; this.finishTime = 0; this.finishPos = 0; this.outroT = 0;
    this.sector = 0; this.sectorStart = 0; this.sectorTimes = [0, 0, 0]; this.medals = [0, 0, 0];
    this.takedowns = 0; this.score = 0; this.maxCombo = 0; this.maxAir = 0; this.position = 6;
    this.holes = HOLES.map((h) => ({ ...h, t: null }));
    this.rec = []; this.recT = 0;
    this.p = {
      s: 0, lat: 0, y: 0, vy: 0, speed: 34, latV: 0, steer: 0, slip: 0,
      drifting: false, driftLocked: false, driftDir: 0, charge: 0, tier: 0, combo: 0, comboT: 0,
      boost: 0.35, boosting: false, burstT: 0, draft: 0, draftOf: null,
      airborne: false, airT: 0, falling: false, fallT: 0, wallT: 0, scrape: 0, braking: false, gas: false, accel: 0,
    };
    this.rivals = this.noRivals ? [] : RIVALS.map(makeRival);
    this.calcPos();
  }

  isFinite() {
    // Recorded samples are append-only and come from the checked player state.
    return finiteFields(this) && finiteFields(this.p) && this.rivals.every(finiteFields) &&
      this.holes.every(finiteFields) && this.sectorTimes.every(Number.isFinite) && this.medals.every(Number.isFinite);
  }

  // Is there no deck under (s, lat)? Edges are forgiving so a visible wheel on concrete counts.
  noGround(s, lat) {
    for (const g of GAPS) if (s > g.s0 && s < g.s1) return true;
    for (const h of this.holes) if (h.t !== null && s > h.s0 && s < h.s1 && this.time > h.t + 0.3) {
      if (lat > COLS[h.col] + (h.col ? 0.7 : -9) && lat < COLS[h.col + 1] - (h.col < 2 ? 0.7 : -9)) return true;
    }
    return false;
  }

  advance(dt, input) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.acc += Math.min(dt, 0.25);
    while (this.acc >= STEP) { this.acc -= STEP; this.step(STEP, input); }
  }

  step(dt, input = newInput()) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    if (!Number.isFinite(input.steer)) input = { ...input, steer: 0 };
    this.time += dt;
    const p = this.p;
    for (const h of this.holes) if (h.t === null && p.s > h.s0 - HOLE_DROP) { h.t = this.time; this.emit('hole', h); }
    if (!this.over) this.stepPlayer(dt, input); else this.outroT += dt;
    if (this.over && this.finished) this.stepOutro(dt);
    else if (p.falling) this.stepFall(dt);
    this.stepWave(dt);
    for (const r of this.rivals) this.stepRival(r, dt);
    if (!this.over && !p.falling) this.contacts(dt);
    this.progress(dt);
  }

  stepPlayer(dt, inp) {
    const p = this.p;
    if (p.falling) return;
    const k = curv(p.s), sf = clamp(p.speed / VMAX, 0, 1.3), v0 = p.speed;
    p.steer += (clamp(inp.steer, -1, 1) - p.steer) * Math.min(1, dt * 11);
    p.gas = !!inp.gas; p.braking = !!inp.brake;

    // --- drift state ---
    // Each banked drift starts a new window. Holding the next drift cannot freeze it.
    if (p.comboT > 0) {
      p.comboT = Math.max(0, p.comboT - dt);
      if (p.comboT < 1e-9) p.combo = p.comboT = 0;
    }
    if (!inp.drift) p.driftLocked = false;
    if (!p.drifting && !p.driftLocked && inp.drift && !p.airborne && !p.scrape && Math.abs(inp.steer) > 0.25 && p.speed > 24) {
      p.drifting = true; p.driftDir = Math.sign(inp.steer); p.charge = 0; p.tier = 0; this.emit('driftStart');
    }
    if (p.drifting) {
      if (!inp.drift || p.speed < 18) this.endDrift(p.speed >= 18);
      else if (!p.airborne) {
        const into = clamp(inp.steer * p.driftDir, -1, 1), bend = clamp(k * p.driftDir / 0.007, 0, 1);
        p.charge += dt * (0.62 + 0.3 * Math.max(0, into) + 0.42 * bend);
        const t = p.charge >= TIERS[2] ? 3 : p.charge >= TIERS[1] ? 2 : p.charge >= TIERS[0] ? 1 : 0;
        if (t > p.tier) { p.tier = t; this.emit('tier', t); }
        this.score += dt * 60 * (1 + p.tier) * Math.max(1, p.combo);
      }
    }

    // --- longitudinal ---
    const wantBoost = !!inp.boost && p.boost > 0.001 && !inp.brake;
    const wasB = p.boosting;
    if (wantBoost) p.boost = Math.max(0, p.boost - dt * 0.3);
    p.boosting = wantBoost || p.burstT > 0;
    p.burstT = Math.max(0, p.burstT - dt);
    if (p.boosting && !wasB) this.emit('boost', wantBoost);
    let max = (p.boosting ? VBOOST : VMAX) + p.draft * 7 + STAGE.tune.vBonus;
    if (p.drifting) max -= 4;
    if (inp.brake) p.speed -= 48 * dt;
    else if (p.boosting) p.speed += (max > p.speed ? 40 * (1 - p.speed / (max + 14)) + 8 : -14) * dt;
    else if (inp.gas) p.speed += (max > p.speed ? 34 * (1 - p.speed / (max + 6)) + 2 : -13) * dt;
    else p.speed -= (5 + p.speed * 0.09) * dt;
    p.speed = clamp(p.speed, 0, 100);

    // --- lateral ---
    const lowV = clamp(p.speed / 22, 0, 1);
    if (p.airborne) p.latV += (p.steer * 7 - p.latV) * Math.min(1, dt * 1.8);
    else {
      const push = -k * p.speed * p.speed * 0.145;   // centrifugal, tamed by banking
      const want = (p.drifting ? p.driftDir * 4.4 + p.steer * 10.5 : p.steer * (8.5 + 6.5 * sf)) * lowV + push;
      p.latV += (want - p.latV) * Math.min(1, dt * (p.drifting ? 5 : 9) * STAGE.tune.grip);
    }
    p.lat += p.latV * dt;
    const slipT = (p.drifting ? p.driftDir * (0.34 + 0.13 * Math.min(3, p.charge)) + p.steer * 0.12 : clamp(p.latV / 55 + p.steer * 0.05, -0.3, 0.3)) * STAGE.tune.slide;
    p.slip += (slipT - p.slip) * Math.min(1, dt * (p.drifting ? 7 : 8.5));

    // --- guardrails ---
    p.scrape = 0;
    if (Math.abs(p.lat) > WALL) {
      const side = Math.sign(p.lat), hit = Math.max(0, p.latV * side);
      p.lat = side * WALL;
      if (p.y < 2.4 && !this.noGround(p.s, p.lat)) {
        p.scrape = side;
        p.speed = Math.max(0, p.speed - Math.min(16, 5 + hit) * dt);
        if (hit > 5 && p.wallT <= 0) {
          p.speed *= 1 - Math.min(0.16, hit * 0.011); p.wallT = 0.35; this.emit('wall', { side, hit });
          if (hit > 8.5) { p.driftLocked = !!inp.drift; if (p.drifting) this.endDrift(false); p.combo = 0; p.comboT = 0; }
        }
      }
      p.latV = hit > 5 ? -side * hit * 0.28 : Math.min(0, p.latV * side) * side;
    }
    if (p.wallT > 0) p.wallT -= dt;

    // --- draft ---
    let best = null, bd = 34;
    if (!p.airborne) for (const r of this.rivals) if (r.alive && !r.airborne && !r.shuntBy) { const d = r.s - p.s; if (d > 3.5 && d < bd && Math.abs(r.lat - p.lat) < 2.1) { bd = d; best = r; } }
    p.draftOf = best;
    const wasD = p.draft;
    p.draft = clamp(p.draft + (best ? dt * (0.55 + 0.5 * (1 - bd / 34)) : -dt * 0.8), 0, 1);
    if (p.draft > 0.25 && best) { p.boost = Math.min(1, p.boost + dt * 0.13 * p.draft); this.score += 40 * dt; }
    if (p.draft >= 1 && wasD < 1) this.emit('draft', best);

    // --- advance + vertical ---
    const s0 = p.s, gy0 = rampHeight(p.s, p.lat);
    p.s += (p.speed * Math.cos(p.drifting ? p.slip * 0.35 : 0) * dt) / clamp(1 - p.lat * k, 0.9, 1.1);
    this.vertical(p, s0, gy0, dt, true);
    p.accel += ((p.speed - v0) / dt - p.accel) * Math.min(1, dt * 8);
  }

  // Shared by hero and rivals: ramps, flight, landing, falling into holes.
  vertical(c, s0, gy0, dt, hero) {
    if (!c.airborne) {
      const g = GAPS.find((q) => s0 < q.s0 && c.s >= q.s0);
      if (g && gy0 > g.h * 0.6) {
        c.airborne = true; c.airT = 0; c.y = g.h; c.vy = clamp(rampSlope(g) * c.speed, 4, 15.5);
        if (hero) this.emit('launch', g); return;
      }
      if (this.noGround(c.s, c.lat)) { c.airborne = true; c.airT = 0; c.vy = 0; } else c.y = rampHeight(c.s, c.lat);
      return;
    }
    const prevY = c.y;
    c.airT += dt; c.vy -= GRAV * dt; c.y += c.vy * dt;
    const gone = this.noGround(c.s, c.lat), gy = rampHeight(c.s, c.lat);
    if (gone) { if (c.y < -1.1) this.fall(c, hero, 'CHASM'); return; }
    if (c.y <= gy) {
      // Test clearance at the exact far lip. A short jump must not snap up
      // through the deck. Partial slab edges still allow a wheel to catch.
      for (const g of GAPS) if (s0 < g.s1 && c.s >= g.s1) {
        const edgeY = prevY + (c.y - prevY) * (g.s1 - s0) / (c.s - s0);
        if (edgeY < 0) { this.fall(c, hero, 'CHASM'); return; }
      }
      if (c.y < gy - 1.1) { this.fall(c, hero, 'CHASM'); return; }
      const v = -c.vy, air = c.airT; c.y = gy; c.vy = 0; c.airborne = false;
      if (!hero) { if (air > 0.4) this.emit('rivalLand', c); return; }
      if (this.finished) return;
      this.maxAir = Math.max(this.maxAir, air);
      if (air > 0.5) { c.boost = Math.min(1, c.boost + 0.14); c.burstT = Math.max(c.burstT, 0.7); this.score += Math.round(air * 500); }
      this.emit('land', { v, air });
    }
  }
  fall(c, hero, why) {
    if (hero) {
      if (c.falling) return;
      if (c.drifting) this.endDrift(false);
      c.falling = c.airborne = true; c.fallT = 0; c.boosting = false; c.scrape = c.draft = c.burstT = c.combo = c.comboT = 0; c.draftOf = null; this.cause = why;
      this.emit('fall', why);
    } else this.rivalOut(c, why, c.shuntBy);
  }
  stepFall(dt) {
    const p = this.p;
    p.fallT += dt; p.vy -= GRAV * dt; p.y += p.vy * dt; p.airborne = true;
    p.speed *= Math.exp(-dt * 0.9); p.s += p.speed * dt * 0.6; p.lat += p.latV * dt * 0.4;
    if (!this.over && p.fallT > 0.85) { this.over = true; this.outroT = 0; this.emit('crash', this.cause); }
    if (p.fallT > 4) { p.y = -80; p.vy = p.latV = p.speed = 0; }
  }
  stepOutro(dt) {   // coast to a stop past the finish line
    const p = this.p, s0 = p.s, gy = rampHeight(p.s, p.lat);
    p.drifting = false; p.boosting = false; p.gas = false; p.draft = 0; p.scrape = 0;
    p.braking = p.speed > 22; p.speed = Math.max(p.s > LEN + 300 ? 0 : 16, p.speed - 13 * dt);
    p.latV += (clamp((2.4 - p.lat) * 1.2, -5, 5) - p.latV) * Math.min(1, dt * 4); p.lat += p.latV * dt;
    p.slip += (p.latV / 40 - p.slip) * Math.min(1, dt * 5);
    p.s += p.speed * dt; this.vertical(p, s0, gy, dt, true);
  }

  endDrift(clean) {
    const p = this.p;
    if (clean && p.tier > 0) {
      p.combo++; p.comboT = 4.5; this.maxCombo = Math.max(this.maxCombo, p.combo);
      const m = 1 + 0.12 * (p.combo - 1);
      p.burstT = Math.max(p.burstT, TIER_BURST[p.tier] * Math.min(1.6, m));
      p.boost = Math.min(1, p.boost + TIER_FILL[p.tier] * Math.min(1.6, m));
      this.score += 150 * p.tier * p.combo;
      this.emit('driftBoost', { tier: p.tier, combo: p.combo });
    } else this.emit('driftEnd');
    p.drifting = false; p.charge = 0; p.tier = 0; p.driftDir = 0;
  }

  stepWave(dt) {
    const p = this.p;
    if (this.attract) { this.collapseS = Math.max(this.collapseS, this.collapseS + (p.s - 24 - this.collapseS) * Math.min(1, dt * 0.6) + p.speed * dt * 0.97); return; }
    if (this.finished) { this.collapseS = Math.min(LEN - 30, this.collapseS + 50 * dt); return; }
    const sec = this.sector, gap = p.s - this.collapseS, WV = STAGE.tune.wave, WM = STAGE.tune.waveMax;
    let v = WV[sec];
    if (gap > WM[sec]) v = Math.max(v, p.speed + (gap - WM[sec]) * 0.35);
    else if (gap < 22) v *= 0.93;                     // a breath of mercy for near-misses
    this.collapseV += (v - this.collapseV) * Math.min(1, dt * 1.5);
    this.collapseS += this.collapseV * dt;
    if (!p.falling && this.collapseS > p.s - 1.5 + (p.airborne ? 8 : 0)) this.fall(p, true, 'COLLAPSE');
  }

  stepRival(r, dt) {
    if (!r.alive) {
      r.outT += dt;
      if (r.outT < 3.4) {
        r.vy -= GRAV * dt; r.y += r.vy * dt; r.s += r.speed * dt; r.lat += r.latV * dt;
        r.speed *= Math.exp(-dt * 0.7); r.spin += r.spinV * dt;
      } else r.speed = r.vy = r.latV = r.spinV = 0;
      // Rivals YOU wreck come back for revenge from behind; the ones the fault takes are gone.
      if (r.wrecked && r.outT > 6.5 && !this.over && !this.p.falling && !this.attract && this.p.s < LEN - 380 && this.p.s - this.collapseS > 52) this.rejoin(r);
      return;
    }
    updateRival(r, this, dt);
    r.lat += r.latV * dt;
    if (Math.abs(r.lat) > WALL) {
      const side = Math.sign(r.lat), hit = Math.max(0, r.latV * side);
      r.lat = side * WALL;
      if (r.y < 2.4 && !this.noGround(r.s, r.lat)) {
        if (r.shuntT > 0 && r.shuntBy && hit > 5.5) { this.rivalOut(r, 'RAIL', true); return; }
        if (hit > 5) this.emit('rivalWall', { r, side });
        if (hit > 0) { r.latV *= -0.3; r.shuntT = 0; }
      } else if (hit > 0) r.latV = 0;
    }
    if (r.shuntT <= 0) r.shuntBy = false;
    const s0 = r.s, gy = rampHeight(r.s, r.lat);
    r.s += r.speed * dt;
    this.vertical(r, s0, gy, dt, false);
    if (r.alive && this.collapseS > r.s) this.rivalOut(r, 'COLLAPSE', false);
    if (!r.finishT && r.s >= LEN) r.finishT = this.time;
  }
  rivalOut(r, why, byPlayer) {
    if (!r.alive) return;
    r.alive = false; r.out = why; r.outT = 0; r.boosting = false; r.drifting = false; r.airborne = true;
    r.shuntT = r.attackT = 0; r.shuntBy = false;
    if (why === 'RAIL') { r.vy = 9; r.latV = Math.sign(r.lat) * 9; r.spinV = 7; } else { r.vy = Math.min(r.vy, 2); r.spinV = 2; }
    if (byPlayer && !this.p.falling && !this.over) {
      const p = this.p;
      r.wrecked = true; this.takedowns++; p.boost = Math.min(1, p.boost + 0.4); this.score += 1000 * Math.max(1, p.combo);
      if (p.combo > 0) p.comboT = Math.max(p.comboT, 4.5);
      this.emit('takedown', { r, why });
    } else this.emit('rivalOut', { r, why });
  }

  rejoin(r) {
    const p = this.p, s = p.s - 34, lat = p.lat > 0 ? -4 : 4;
    for (const o of this.rivals) if (o.alive && Math.abs(o.s - s) < 9) return;
    if (this.noGround(s, lat) || hazardLat(s, lat, 60)) return;
    Object.assign(r, makeRival(RIVALS[r.id], r.id), { s, lat, targetLat: lat, speed: p.speed + 5, cool: 2.5, lead: 70 });
    this.emit('rejoin', r);
  }

  contacts(dt) {
    const p = this.p;
    for (const r of this.rivals) {
      if (!r.alive || Math.abs(r.y - p.y) > 1.3) continue;
      const ds = r.s - p.s, dl = r.lat - p.lat;
      if (Math.abs(ds) > 4.5 || Math.abs(dl) > 2.15) continue;
      const side = Math.sign(dl) || 1, closing = (p.latV - r.latV) * side, pen = 2.15 - Math.abs(dl);
      const rear = Math.abs(ds) > 3.4 && Math.abs(dl) < 1.5;
      const power = p.boosting || p.drifting;
      const sideHit = closing > (power ? 2 : 5) && p.latV * side > (power ? 1 : 3.5);
      const ram = power && rear && ds > 0 && p.speed > r.speed;
      if (!this.over && r.shuntT <= 0 && (sideHit || ram)) {
        // SHUNT: slam them sideways
        r.shuntT = 1.0; r.shuntBy = true; r.attackT = 0;
        r.latV = side * (8.5 + Math.min(5, Math.max(0, closing) * 0.45) + (power ? 3 : 0));
        r.speed = Math.min(r.speed, p.speed * 0.97);
        if (rear) p.speed *= 0.97; p.latV -= side * 4;
        this.score += 200; this.emit('shunt', { r, side });
      } else if (r.attackT > 0) {
        p.latV += side * -11; r.latV = side * 5; r.attackT = 0; p.speed *= 0.95;
        this.emit('hit', { r, side: -side });
      } else if (rear && r.shuntT <= 0) {
        if (ds > 0) { p.speed = Math.max(0, Math.min(p.speed, r.speed - 1)); if (p.wallT <= 0) { p.wallT = 0.4; this.emit('bump', { r, side }); } }
        else r.speed = Math.max(0, Math.min(r.speed, p.speed - 1));
        continue;
      }
      // positional separation
      const wp = clamp(pen * 0.5, 0, 0.2);
      p.lat = clamp(p.lat - side * wp, -WALL, WALL); r.lat += side * wp;
    }
    for (let i = 0; i < this.rivals.length; i++) for (let j = i + 1; j < this.rivals.length; j++) {
      const a = this.rivals[i], b = this.rivals[j];
      if (!a.alive || !b.alive || Math.abs(a.y - b.y) > 1.3) continue;
      const ds = b.s - a.s, dl = b.lat - a.lat;
      if (Math.abs(ds) < 4.8 && Math.abs(dl) < 2.2) {
        const sd = Math.sign(dl) || 1;
        if (Math.abs(ds) > 3.5) { const behind = ds > 0 ? a : b; behind.speed = Math.max(0, behind.speed - 14 * dt); }
        a.lat -= sd * 2.5 * dt; b.lat += sd * 2.5 * dt;
      }
    }
  }

  calcPos() { let n = 1; for (const r of this.rivals) if (r.alive && r.s > this.p.s) n++; this.position = n; }
  progress(dt) {
    const p = this.p;
    if (!this.over && !p.falling) this.calcPos();
    if (this.over || p.falling) return;
    this.recT += dt;
    if (this.recT >= GHOST_DT || !this.rec.length) { this.recT = Math.max(0, this.recT - GHOST_DT); this.rec.push(+p.s.toFixed(2), +p.lat.toFixed(2), +p.y.toFixed(2), +p.slip.toFixed(3)); }
    if (this.attract) { this.sector = sectorAt(p.s); return; }
    if (p.s >= SECTORS[this.sector].s1) {
      const i = this.sector, t = this.time - this.sectorStart;
      this.sectorTimes[i] = t; this.medals[i] = medalFor(i, t); this.sectorStart = this.time;
      if (i < 2) { this.sector++; p.boost = Math.min(1, p.boost + 0.2); }
      this.emit('sector', { i, t, medal: this.medals[i] });
      if (i === 2) {
        if (p.drifting) this.endDrift(true);
        this.finished = true; this.over = true; this.outroT = 0; this.finishTime = this.time; this.finishPos = this.position;
        this.score += Math.max(0, 7 - this.position) * 500 + this.medals.reduce((a, b) => a + b, 0) * 400;
        this.emit('finish', { time: this.time, pos: this.position });
      }
    }
  }
  rank() {
    if (!this.finished) return '-';
    const pts = (7 - this.finishPos) + this.medals.reduce((a, b) => a + b, 0) + Math.min(4, this.takedowns) + (this.maxCombo >= 3 ? 1 : 0);
    return pts >= 17 ? 'S' : pts >= 13 ? 'A' : pts >= 9 ? 'B' : 'C';
  }
}

// Demo driver: used by the title screen, the built-in par ghost and setAutoPilot().
export function autopilot(sim, out) {
  const p = sim.p, k = curv(p.s + p.speed * 0.25), ka = Math.abs(k);
  out.gas = true; out.brake = false;
  let t = clamp(k * 560, -4.6, 4.6);
  const look = p.speed * 1.9, hz = hazardLat(p.s, p.lat, look);
  if (!hz) for (const r of sim.rivals) {     // set up shunts / dodge traffic
    if (!r.alive) continue; const d = r.s - p.s, l = r.lat - p.lat;
    if (d > -3 && d < 5 && r.shuntT <= 0) t = r.lat + Math.sign(l) * 3; else if (d > 5 && d < 24 && Math.abs(l) < 2.4) t = p.boosting ? r.lat : r.lat + (r.lat > 0 ? -2.7 : 2.7);
  }
  if (hz) {
    if (hz.ramp) t = hz.lat;
    else { const a = COLS[hz.hole.col] - 2, b = COLS[hz.hole.col + 1] + 2; if (Math.abs(hz.lat - p.lat) > 0.01) t = hz.lat; else if (t > a && t < b) t = p.lat <= a ? a - 0.3 : b + 0.3; else if (p.lat <= a) t = Math.min(t, a); else t = Math.max(t, b); }
  }
  t = clamp(t, -6.8, 6.8);
  const push = -k * p.speed * p.speed * 0.145, want = (t - p.lat) * 2.8 - push;
  const danger = hz && hz.d < p.speed * 0.6 && Math.abs(t - p.lat) > 1.2;
  out.drift = p.airborne ? false : p.drifting
    ? !(danger || p.tier === 3 || (p.tier >= 1 && k * p.driftDir < 0.0022) || k * p.driftDir < 0.0008)
    : ka > 0.0042 && !danger && !(hz && hz.ramp);
  if (out.drift && !p.drifting) out.steer = Math.sign(k);
  else out.steer = clamp(p.drifting ? (want - p.driftDir * 4.4) / 10.5 : want / (8.5 + 6.5 * clamp(p.speed / VMAX, 0, 1.3)), -1, 1);
  out.boost = !p.drifting && p.boost > (p.boosting ? 0.02 : 0.45) && ka < 0.006 && !danger;
  return out;
}

const parCache = {};
export function parGhost() {   // a clean solo autopilot lap per stage, simulated once on demand (a few ms)
  if (parCache[STAGE.id]) return parCache[STAGE.id];
  const sim = new Sim({ noRivals: true }), inp = newInput();
  for (let i = 0; i < 120 * 120 && !sim.over; i++) { autopilot(sim, inp); inp.boost = inp.boost && sim.p.boost > 0.5; sim.step(STEP, inp); }
  return (parCache[STAGE.id] = { time: sim.finishTime, data: sim.rec, ok: sim.finished, sectors: sim.sectorTimes });
}
export function sampleGhost(data, t, o) {
  if (!Number.isFinite(t) || t < 0 || !data || data.length % 4) return false;
  const n = data.length / 4 - 1; if (n < 1) return false;
  const u = t / GHOST_DT; if (u >= n) return false;
  const i = u | 0, f = u - i, a = i * 4;
  for (let j = a; j < a + 8; j++) if (!Number.isFinite(data[j]) || Math.abs(data[j]) > LEN + 1) return false;
  o.s = data[a] + (data[a + 4] - data[a]) * f; o.lat = data[a + 1] + (data[a + 5] - data[a + 1]) * f;
  o.y = data[a + 2] + (data[a + 6] - data[a + 2]) * f; o.slip = data[a + 3] + (data[a + 7] - data[a + 3]) * f;
  return true;
}
