// The collapsing highway: every slab, rail, gantry and pier is an "entity" whose collapse is
// animated in the vertex shader from one texel, so 1,500+ independent pieces cost no CPU
// and a restart is a single texture wipe.
import * as THREE from '../vendor/three.module.js';
import { S0, S1, ROW, HALF, COLS, LEN, STAGE, GAPS, HOLES, GANTRIES, RAMP_LEN, HOLE_WARN, HOLE_DROP, frame, newFrame, sectorAt, hash, clamp, smooth, rampHeight } from './trackdata.js';
import { COMMON, COLLAPSE_VERT, mat, PALETTES } from './shaders.js';
import { PBR } from './pbr.js';

const CHUNK = 128, NEVER = 1e9;
const f0 = newFrame();

// Growable typed vertex sink
class Sink {
  constructor(spec) { this.spec = spec; this.d = {}; for (const k in spec) this.d[k] = []; this.idx = []; }
  // register the last four vertices as two triangles
  q4() { const n = this.d.position.length / 3 - 4; this.idx.push(n, n + 1, n + 2, n, n + 2, n + 3); }
  geo() {
    const g = new THREE.BufferGeometry();
    for (const k in this.spec) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(this.d[k]), this.spec[k]));
    g.setIndex(this.idx); g.computeBoundingSphere(); g.boundingSphere.radius += 45; return g;
  }
}
const ROAD_SPEC = { position: 3, normal: 3, aFwd: 3, aRoad: 2, aLoc: 4, aEnt: 1, aPivot: 3, aHaz: 1 };
const STR_SPEC = { position: 3, normal: 3, aCol: 3, aEmi: 4, aEnt: 1, aPivot: 3, aKind: 1 };

export class Track {
  constructor(scene, tex, lite) {
    this.lite = lite; this.roadTex = tex; this.chunks = []; this.group = new THREE.Group(); scene.add(this.group);
    this.build();
  }
  // (Re)build every mesh for the active stage. Materials and shader programs are reused; old geometry and
  // the entity texture are released, so switching stages never leaks GPU buffers or leaves duplicate meshes.
  build() {
    for (const c of this.chunks) { this.group.remove(c); c.geometry.dispose(); }
    if (this.tex) this.tex.dispose();
    this.ents = []; this.chunks = []; this.road = new Map(); this.str = new Map();
    this.buildDeck(0, COLS, false);
    this.buildTwin();
    this.buildRamps(); this.buildGantries(); this.buildPiers();
    this.finalize(this.roadTex, this.lite);
  }
  sink(map, spec, s) { const k = Math.floor((s - S0) / CHUNK); if (!map.has(k)) map.set(k, new Sink(spec)); return map.get(k); }
  ent(trig, off, piv, slab, hole) { this.ents.push({ trig, off, slab, hole }); return { id: this.ents.length - 1, piv }; }
  pt(s, lat, y) { frame(s, f0); return [f0.px + f0.rx * lat + f0.ux * y, f0.py + f0.ry * lat + f0.uy * y, f0.pz + f0.rz * lat + f0.uz * y]; }

  // structural quad (a,b,c,d counter-clockwise from outside)
  quad(k, a, b, c, d, e, col, emi, kind = 0) {
    const D = k.d, ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (const p of [a, b, c, d]) { D.position.push(p[0], p[1], p[2]); D.normal.push(nx, ny, nz); D.aCol.push(...col); D.aEmi.push(...emi); D.aEnt.push(e.id); D.aPivot.push(...e.piv); D.aKind.push(kind); }
    k.q4();
  }
  // box in track space between two (lat,y) centre points at stations sa..sb
  beam(k, sa, sb, l0, l1, y0, y1, e, col, emi, off = 0, kind = 0) {
    const P = (s, l, y) => this.pt(s, l + off, y);
    const a = P(sa, l0, y0), b = P(sa, l1, y0), c = P(sa, l1, y1), d = P(sa, l0, y1), A = P(sb, l0, y0), B = P(sb, l1, y0), C = P(sb, l1, y1), D = P(sb, l0, y1);
    this.quad(k, a, b, c, d, e, col, emi, kind); this.quad(k, B, A, D, C, e, col, emi, kind);
    this.quad(k, d, c, C, D, e, col, emi, kind); this.quad(k, A, B, b, a, e, col, emi, kind);
    this.quad(k, A, a, d, D, e, col, emi, kind); this.quad(k, b, B, C, c, e, col, emi, kind);
  }
  // free strut between two world points with square section
  strut(k, a, b, w, e, col, emi) {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize(), t = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const u = new THREE.Vector3().crossVectors(d, t).normalize().multiplyScalar(w), v = new THREE.Vector3().crossVectors(d, u).normalize().multiplyScalar(w);
    const c = (p, i, j) => [p[0] + u.x * i + v.x * j, p[1] + u.y * i + v.y * j, p[2] + u.z * i + v.z * j];
    const R = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let i = 0; i < 4; i++) { const p = R[i], q = R[(i + 1) % 4]; this.quad(k, c(a, ...q), c(a, ...p), c(b, ...p), c(b, ...q), e, col, emi); }
  }

  buildDeck(off, cols, twin) {
    const rows = Math.round((S1 - S0) / ROW), nc = cols.length - 1, half = cols[nc];
    const inGap = (s) => GAPS.some((g) => s >= g.s0 && s < g.s1);
    // jittered lattice => jagged fracture lines that still tile perfectly
    const nodeS = (r, c) => { const s = S0 + r * ROW, edge = !twin && GAPS.some((g) => s === g.s0 || s === g.s1); return s + (edge ? 0 : (hash(r * 7 + c * 131 + off) - 0.5) * 2.6); };
    const nodeL = (r, c) => (c === 0 || c === nc ? cols[c] : cols[c] + (hash(r * 13 + c * 57 + off) - 0.5) * 1.7);
    for (let r = 0; r < rows; r++) {
      const s = S0 + r * ROW; if (!twin && inGap(s)) continue;
      if (twin && !this.twinAt(s, off)) continue;
      const K = this.sink(this.road, ROAD_SPEC, s), T = this.sink(this.str, STR_SPEC, s), sec = sectorAt(s);
      for (let c = 0; c < nc; c++) {
        const hole = twin ? null : HOLES.findIndex((h) => s >= h.s0 && s < h.s1 && h.col === c);
        const lc = (cols[c] + cols[c + 1]) / 2, trig = s + ROW / 2 + hash(r * 3.1 + c * 9.7 + off) * 7 - 2;
        const piv = this.pt(s + ROW / 2, off + lc + (hash(r + c * 31) - 0.5) * 3, -0.6);
        const e = this.ent(trig, twin ? this.twinLead : 0, piv, true, hole !== null && hole >= 0 ? hole : -1);
        const N = 2, cor = [];
        for (let i = 0; i <= N; i++) { const t = i / N; for (const q of [0, 1]) cor.push([nodeS(r, c + q) * (1 - t) + nodeS(r + 1, c + q) * t, nodeL(r, c + q) * (1 - t) + nodeL(r + 1, c + q) * t, q, t]); }
        const thick = 0.75 + 0.5 * hash(r * 5 + c), holed = (ss) => !twin && HOLES.some((h) => ss >= h.s0 - 44 && ss < h.s0 && h.col === c);
        const gapAhead = (ss) => !twin && GAPS.some((g) => ss >= g.s0 - 60 && ss < g.s0);
        for (let i = 0; i < N; i++) {
          const a = cor[i * 2], b = cor[i * 2 + 1], d = cor[i * 2 + 2], q = cor[i * 2 + 3];
          for (const v of [a, b, q, d]) {
            frame(v[0], f0); const D = K.d, l = v[1] + off;
            D.position.push(f0.px + f0.rx * l, f0.py + f0.ry * l, f0.pz + f0.rz * l); D.normal.push(f0.ux, f0.uy, f0.uz); D.aFwd.push(f0.fx, f0.fy, f0.fz);
            D.aRoad.push(twin ? v[1] : l, v[0]); D.aLoc.push(v[2], v[3], cols[c + 1] - cols[c], twin ? 1 : 0); D.aEnt.push(e.id); D.aPivot.push(...e.piv); D.aHaz.push(holed(s) ? 1 : gapAhead(s) ? 0.5 : 0);
          }
          K.q4();
          // underside + flanks
          const P = (v, y, inset = 0) => this.pt(v[0], off + lc + (v[1] - lc) * (1 - inset), y), con = [0.13, 0.125, 0.14], no = [0, 0, 0, 0], mag = [0, 0, 0, 2];
          this.quad(T, P(d, -thick, .1), P(q, -thick, .1), P(b, -thick, .1), P(a, -thick, .1), e, con, no);
          this.quad(T, P(d, 0), P(d, -thick, .1), P(a, -thick, .1), P(a, 0), e, con, mag);
          this.quad(T, P(b, 0), P(b, -thick, .1), P(q, -thick, .1), P(q, 0), e, con, mag);
          if (i === 0) this.quad(T, P(a, 0), P(a, -thick, .1), P(b, -thick, .1), P(b, 0), e, con, mag);
          if (i === N - 1) this.quad(T, P(q, 0), P(q, -thick, .1), P(d, -thick, .1), P(d, 0), e, con, mag);
        }
        // girders + rebar whiskers poking out of the fracture faces
        const sa = s + 0.5, sb = s + ROW - 0.5;
        this.beam(T, sa, sb, lc - 0.28, lc + 0.28, -thick - 0.75, -thick + 0.02, e, [0.07, 0.07, 0.085], [0, 0, 0, 0], off);
        if (!twin && !this.lite) for (let j = 0; j < 3; j++) {
          const l = lc + (j - 1) * 1.6 + hash(r * j + c), end = j % 2 ? s : s + ROW, dir = j % 2 ? -1 : 1;
          this.strut(T, this.pt(end - dir * 0.8, off + l, -0.35), this.pt(end + dir * 0.35, off + l + 0.15, -0.5 - 0.2 * j), 0.035, e, [0.20, 0.09, 0.05], [0, 0, 0, 0]);
        }
        // rubble that only exists once this slab fails
        const nr = this.lite ? (twin ? 0 : 1) : twin ? 1 : 2;
        for (let j = 0; j < nr; j++) {
          const rr = 0.18 + 0.4 * hash(r * 3 + c * 7 + j * 11), l = off + lc + (hash(r + j * 5 + c) - 0.5) * 4, ss = s + 1 + hash(r * 2 + j) * 6, pv = this.pt(ss, l, 0);
          const re = this.ent(trig, twin ? this.twinLead : 0, pv, false, hole !== null && hole >= 0 ? hole : -1), y0 = -rr, y1 = rr * 0.7;
          this.ents[re.id].debris = true;
          this.beam(T, ss - rr, ss + rr * 0.8, l - rr, l + rr * 1.1, y0, y1, re, [0.16, 0.14, 0.14], [0, 0, 0, 2], 0, 1);
        }
        // guard rails ride on the outer slabs, so they shear away with them
        for (const sd of [-1, 1]) {
          if ((sd < 0 && c !== 0) || (sd > 0 && c !== nc - 1)) continue;
          const g = sd < 0 ? [-half - 0.42, -half + 0.02] : [half - 0.02, half + 0.42], pal = PALETTES[sec], nn = sd < 0 ? pal.nA : pal.nB, h = twin ? 0.6 : 0.62;
          for (const [x0, x1] of [[s, s + ROW / 2], [s + ROW / 2, s + ROW]]) {
            this.beam(T, x0, x1, g[0], g[1], -0.9, h, e, [0.10, 0.10, 0.125], [0, 0, 0, 0], off);
            const m = (g[0] + g[1]) / 2; this.beam(T, x0 + 0.03, x1 - 0.03, m - 0.07, m + 0.07, h + 0.22, h + 0.35, e, [0, 0, 0], [nn[0], nn[1], nn[2], 1], off);
          }
          const m = (g[0] + g[1]) / 2; this.beam(T, s + 0.4, s + 0.6, m - 0.08, m + 0.08, h, h + 0.3, e, [0.1, 0.1, 0.12], [0, 0, 0, 0], off);
        }
      }
    }
  }
  // A parallel carriageway fails ~150 m AHEAD of the main wave, so the disaster is always on screen.
  twinAt(s, off) { const k = LEN / 3200, side = off < 0 ? 0 : 1; return side === 0 ? (s < 1010 * k || (s > 2130 * k && s < 3300 * k)) : (s > 1060 * k && s < 3300 * k && (s < 2000 * k || s > 2300 * k)); }
  buildTwin() { this.twinLead = 150; for (const off of [-31, 33]) this.buildDeck(off, [-5, 0, 5], true); }

  buildRamps() {
    for (const g of GAPS) {
      const T = this.sink(this.str, STR_SPEC, g.s0 - 8), e = this.ent(g.s0 - 6, 0, this.pt(g.s0 - 8, g.lat, 0), false, -1), n = 8, st = RAMP_LEN / n, a = g.lat - g.hw, b = g.lat + g.hw;
      for (let i = 0; i < n; i++) {
        const s0 = g.s0 - RAMP_LEN + i * st, s1 = s0 + st, y0 = rampHeight(s0 + 1e-4, g.lat) + 0.02, y1 = i === n - 1 ? g.h : rampHeight(s1, g.lat);
        this.quad(T, this.pt(s0, a, y0), this.pt(s0, b, y0), this.pt(s1, b, y1), this.pt(s1, a, y1), e, [0, 0, 0], [0, 0, 0, 3]);
        const C = T.d.aCol, n0 = C.length - 12; [[-1, i], [1, i], [1, i + 1], [-1, i + 1]].forEach(([u, v], q) => { C[n0 + q * 3] = u; C[n0 + q * 3 + 1] = v / n; });
        this.quad(T, this.pt(s1, a, 0), this.pt(s0, a, 0), this.pt(s0, a, y0), this.pt(s1, a, y1), e, [0.10, 0.10, 0.12], [0, 0, 0, 0]);
        this.quad(T, this.pt(s0, b, 0), this.pt(s1, b, 0), this.pt(s1, b, y1), this.pt(s0, b, y0), e, [0.10, 0.10, 0.12], [0, 0, 0, 0]);
        for (const l of [a, b]) this.quad(T, this.pt(s0, l - 0.16, y0 + 0.03), this.pt(s0, l + 0.16, y0 + 0.03), this.pt(s1, l + 0.16, y1 + 0.03), this.pt(s1, l - 0.16, y1 + 0.03), e, [0, 0, 0], [0.3, 2.4, 3.4, 1]);
      }
      this.quad(T, this.pt(g.s0, b, 0), this.pt(g.s0, a, 0), this.pt(g.s0, a, g.h), this.pt(g.s0, b, g.h), e, [0.1, 0.1, 0.12], [0, 0, 0, 2]);
      // beacon pylons mark the launch lane from far away
      for (const l of [a - 0.5, b + 0.5]) if (Math.abs(l) < 8.9) {
        this.beam(T, g.s0 - 16.4, g.s0 - 16, l - 0.12, l + 0.12, 0, 3.4, e, [0.08, 0.08, 0.1], [0, 0, 0, 0]);
        this.beam(T, g.s0 - 16.5, g.s0 - 15.9, l - 0.17, l + 0.17, 1.2, 3.3, e, [0, 0, 0], [0.3, 2.4, 3.4, 1]);
      }
      // landing edge marker
      const T2 = this.sink(this.str, STR_SPEC, g.s1), e2 = this.ent(g.s1 + 4, 0, this.pt(g.s1 + 2, 0, 0), false, -1);
      this.quad(T2, this.pt(g.s1 + 1.5, -8.6, 0.03), this.pt(g.s1 + 1.5, 8.6, 0.03), this.pt(g.s1 + 2, 8.6, 0.03), this.pt(g.s1 + 2, -8.6, 0.03), e2, [0, 0, 0], [3.6, 1.0, 0.1, 1]);
    }
  }

  buildGantries() {
    const dk = [0.055, 0.055, 0.075], no = [0, 0, 0, 0], style = { portal: 0, viaduct: 1, ring: 2 }[STAGE.look.gantry];
    for (const g of GANTRIES) {
      const kind = style === undefined ? g.sector : style;
      const T = this.sink(this.str, STR_SPEC, g.s), s = g.s, e = this.ent(s + 5, 0, this.pt(s, 0, 2), false, -1), p = PALETTES[g.sector], A = [...p.nA, 1], B = [...p.nB, 1], alt = g.k % 2 ? A : B, oth = g.k % 2 ? B : A;
      if (g.finish) {
        const W = [2.6, 2.6, 2.9, 1], H = 11;
        for (const d of [-1, 1]) { this.beam(T, s - 0.9, s + 0.9, d * 10.6 - 0.8, d * 10.6 + 0.8, -1, H + 1, e, dk, no); this.beam(T, s - 1, s - 0.92, d * 10.6 - 0.25, d * 10.6 + 0.25, 0, H, e, [0, 0, 0], W); }
        this.beam(T, s - 0.9, s + 0.9, -11.4, 11.4, H, H + 2.6, e, dk, no);
        this.quad(T, this.pt(s - 0.95, -9, H + 0.2), this.pt(s - 0.95, 9, H + 0.2), this.pt(s - 0.95, 9, H + 2.4), this.pt(s - 0.95, -9, H + 2.4), e, [0, 0, 0], [0, 0, 0, 5]);
        this.quad(T, this.pt(s - 1.5, -8.8, 0.03), this.pt(s - 1.5, 8.8, 0.03), this.pt(s + 1.5, 8.8, 0.03), this.pt(s + 1.5, -8.8, 0.03), e, [0, 0, 0], [0, s, 0, 6]);
        continue;
      }
      if (kind === 0) {             // overpass portal: box truss with a sign slab and double neon tubes
        const H = 9.6;
        for (const d of [-1, 1]) { this.beam(T, s - 0.35, s + 0.35, d * 10.1 - 0.4, d * 10.1 + 0.4, -1, H + 0.9, e, dk, no); this.beam(T, s - 0.45, s - 0.37, d * 10.1 - 0.1, d * 10.1 + 0.1, 0.6, H, e, [0, 0, 0], oth); }
        this.beam(T, s - 0.5, s + 0.5, -10.5, 10.5, H, H + 0.9, e, dk, no);
        this.beam(T, s - 0.62, s - 0.52, -9.4, 9.4, H + 0.08, H + 0.24, e, [0, 0, 0], alt); this.beam(T, s - 0.62, s - 0.52, -9.4, 9.4, H + 0.62, H + 0.74, e, [0, 0, 0], oth);
        this.beam(T, s + 0.52, s + 0.62, -9.4, 9.4, H + 0.3, H + 0.5, e, [0, 0, 0], alt); for (const d of [-1, 1]) this.beam(T, s + 0.37, s + 0.45, d * 10.1 - 0.1, d * 10.1 + 0.1, 0.6, H, e, [0, 0, 0], oth);
        const x = (g.k % 3 - 1) * 4;
        this.beam(T, s - 0.3, s + 0.1, x - 3.2, x + 3.2, H + 1.1, H + 3.7, e, dk, no);
        this.quad(T, this.pt(s - 0.33, x - 3, H + 1.25), this.pt(s - 0.33, x + 3, H + 1.25), this.pt(s - 0.33, x + 3, H + 3.55), this.pt(s - 0.33, x - 3, H + 3.55), e, alt.slice(0, 3).map((v) => v * 0.4), [g.k, 0, 0, 4]);
      } else if (kind === 1) {      // viaduct: cable-stayed A-frame with glowing stays
        const top = this.pt(s, 0, 31), sh = 11;
        for (const d of [-1, 1]) {
          const mid = this.pt(s, d * 10.6, sh), foot = this.pt(s, d * 10.6, -14);
          this.strut(T, foot, mid, 0.75, e, dk, no); this.strut(T, mid, top, 0.6, e, dk, no);
          this.strut(T, this.pt(s - 0.8, d * 10.6, 0.8), this.pt(s - 0.8, d * 10.6, sh), 0.09, e, [0, 0, 0], alt); this.strut(T, this.pt(s - 0.8, d * 10.5, sh), this.pt(s - 0.6, d * 0.5, 30.4), 0.09, e, [0, 0, 0], alt);
          for (let j = 1; j <= 4; j++) for (const q of [-1, 1]) this.strut(T, this.pt(s + q * j * 10, d * 9.3, 0.6), this.pt(s, d * (0.6 + 0.9 * (4 - j)), 30 - (4 - j) * 3), 0.035, e, [0, 0, 0], [oth[0] * 0.38, oth[1] * 0.38, oth[2] * 0.38, 1]);
        }
        this.beam(T, s - 0.5, s + 0.5, -10.4, 10.4, 9.6, 10.5, e, dk, no); this.beam(T, s - 0.62, s - 0.52, -9.8, 9.8, 9.7, 9.9, e, [0, 0, 0], oth);
      } else {                      // core: broken octagonal ring gate with blades
        const n = 10, R = 11.4, cy = 2.4, P = (a, r, ds) => this.pt(s + ds, Math.sin(a) * r, cy + Math.cos(a) * r * 0.86);
        for (let j = 0; j < n; j++) {
          const a0 = -2.15 + (4.3 * j) / n, a1 = -2.15 + (4.3 * (j + 1)) / n - 0.025;
          this.strut(T, P(a0, R + 0.7, 0), P(a1, R + 0.7, 0), 0.62, e, dk, no); this.strut(T, P(a0 + 0.03, R, -0.6), P(a1 - 0.03, R, -0.6), 0.085, e, [0, 0, 0], j % 2 ? alt : oth);
          if (j % 3 === g.k % 3) this.strut(T, P((a0 + a1) / 2, R + 1, 0), P((a0 + a1) / 2, R + 4.5 + 3 * hash(j + g.k), 1.5), 0.3, e, dk, [0, 0, 0, 2]);
        }
      }
    }
  }
  buildPiers() {
    for (let s = S0 + 20; s < S1; s += 48) {
      if (GAPS.some((g) => s > g.s0 - 6 && s < g.s1 + 6)) continue;
      const T = this.sink(this.str, STR_SPEC, s), e = this.ent(s + 9, 0, this.pt(s, 0, -8), false, -1), c = [0.10, 0.095, 0.115], no = [0, 0, 0, 0], y = frame(s, f0).py;
      this.beam(T, s - 1.3, s + 1.3, -8.2, 8.2, -3.4, -1.7, e, c, no);
      for (const l of [-4.6, 4.6]) { const a = this.pt(s, l, -3), b = [a[0], y - 95, a[2]]; this.strut(T, b, a, 1.25, e, c, no); }
    }
  }

  finalize(tex, lite) {
    const n = this.ents.length, h = Math.ceil(n / 128);
    this.data = new Float32Array(128 * h * 4);
    this.tex = new THREE.DataTexture(this.data, 128, h, THREE.RGBAFormat, THREE.FloatType); this.tex.magFilter = this.tex.minFilter = THREE.NearestFilter;
    if (this.roadMat) { this.uEnt.value = this.tex; this.finishMeshes(); return; }
    this.uEnt = { value: this.tex };
    this.uRoad = {
      tEnt: this.uEnt, tRoad: { value: tex.road },
      uGanP: { value: [0, 1, 2].map(() => new THREE.Vector3(0, -9999, 0)) }, uGanF: { value: [0, 1, 2].map(() => new THREE.Vector3(0, 0, -1)) },
      uGanR: { value: [0, 1, 2].map(() => new THREE.Vector3(1, 0, 0)) }, uGanC: { value: [0, 1, 2].map(() => new THREE.Vector3()) }, uGanD: { value: [0, 1, 2].map(() => new THREE.Vector3()) },
      uCarP: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, -9999, 0, 0)) }, uCarF: { value: Array.from({ length: 6 }, () => new THREE.Vector3(0, 0, -1)) }, uCarC: { value: Array.from({ length: 6 }, () => new THREE.Vector4()) },
      uHead: { value: 1 },
    };
    this.roadMat = mat({ uniforms: this.uRoad, vertexShader: ROAD_VERT, fragmentShader: ROAD_FRAG, side: THREE.DoubleSide, defines: lite ? { LITE: 1 } : {} });
    this.strMat = mat({ uniforms: { tEnt: this.uEnt }, vertexShader: STR_VERT, fragmentShader: STR_FRAG, side: THREE.DoubleSide, defines: lite ? { LITE: 1 } : {} });
    this.strDepth = mat({ uniforms: { tEnt: this.uEnt }, vertexShader: STR_DEPTH, fragmentShader: 'void main(){ gl_FragColor = vec4(1.0); }', side: THREE.DoubleSide });
    this.finishMeshes();
  }
  finishMeshes() {
    this.order = this.ents.map((e, i) => i).filter((i) => this.ents[i].hole < 0).sort((a, b) => this.key(a) - this.key(b));
    this.holeEnts = HOLES.map((_, k) => this.ents.map((e, i) => i).filter((i) => this.ents[i].hole === k));
    this.casters = [];
    for (const [m, mt] of [[this.str, this.strMat], [this.road, this.roadMat]]) for (const [k, sk] of m) { const me = new THREE.Mesh(sk.geo(), mt); me.renderOrder = -1; me.userData.s = S0 + (k + 0.5) * CHUNK; this.group.add(me); this.chunks.push(me); if (mt === this.strMat) this.casters.push(me); }
    this.road = this.str = null;
    this.debris = this.ents.flatMap((e, i) => e.debris ? [i * 4] : []);
    this.slabTotal = this.ents.filter((e) => e.slab).length;
    this.reset();
  }
  key(i) { const e = this.ents[i]; return e.trig - e.off; }
  reset() {
    for (let i = 0; i < this.ents.length; i++) { const e = this.ents[i], j = i * 4; this.data[j] = NEVER; this.data[j + 1] = e.off; this.data[j + 2] = 0; this.data[j + 3] = e.trig - e.off; }
    this.head = 0; this.fallen = 0; this.tex.needsUpdate = true; this.onSlab = this.onSlab || null;
  }
  // Same birth times and visibility window as the collapse vertex shader.
  liveDebris(t) {
    let count = 0;
    for (const i of this.debris) {
      const age = t - this.data[i];
      if (age >= 0 && age <= 3.4) count++;
    }
    return count;
  }
  // Fire every entity the wave has passed. New failures are reported so FX can bloom there.
  update(sim, report) {
    const D = this.data, t = sim.time; let dirty = false;
    if (t <= 0) return;
    while (this.head < this.order.length && this.key(this.order[this.head]) <= sim.collapseS) {
      const i = this.order[this.head++], e = this.ents[i]; D[i * 4] = t; dirty = true;
      if (e.slab) { this.fallen++; if (report && t > 0.1) report(e); }
    }
    for (let k = 0; k < sim.holes.length; k++) {
      const h = sim.holes[k], warn = h.t !== null ? 1 : smooth(h.s0 - HOLE_WARN, h.s0 - HOLE_DROP, sim.p.s);
      const L = this.holeEnts[k]; if (!L.length || (Math.abs(D[L[0] * 4 + 2] - warn) < 0.01 && !(h.t !== null && D[L[0] * 4] >= NEVER))) continue;
      dirty = true;
      for (const i of L) { D[i * 4 + 2] = warn; if (h.t !== null && D[i * 4] >= NEVER) { D[i * 4] = h.t + hash(i) * 0.22; if (this.ents[i].slab) { this.fallen++; if (report) report({ trig: h.s0 + 12, off: 0, holeCol: h.col }); } } }
    }
    if (dirty) this.tex.needsUpdate = true;
  }
  // Reflection inputs + chunk culling by track distance.
  view(camS, far, back = 260) {
    for (const c of this.chunks) { const d = c.userData.s - camS; c.visible = d > -back - CHUNK / 2 && d < far + CHUNK / 2; }
    let j = 0; const u = this.uRoad;
    for (const g of GANTRIES) {
      if (g.s < camS + 1) continue; if (j >= 3) break;
      frame(g.s, f0); const p = PALETTES[g.sector], a = g.k % 2 ? p.nA : p.nB, b = g.k % 2 ? p.nB : p.nA;
      u.uGanP.value[j].set(f0.px, f0.py, f0.pz); u.uGanF.value[j].set(f0.fx, f0.fy, f0.fz); u.uGanR.value[j].set(f0.rx, f0.ry, f0.rz);
      if (g.finish) { u.uGanC.value[j].set(2.6, 2.6, 2.9); u.uGanD.value[j].set(2.6, 2.6, 2.9); } else { u.uGanC.value[j].fromArray(a); u.uGanD.value[j].fromArray(b); } j++;
    }
    for (; j < 3; j++) { u.uGanC.value[j].set(0, 0, 0); u.uGanD.value[j].set(0, 0, 0); }
  }
}

const ROAD_VERT = COMMON + COLLAPSE_VERT + /* glsl */`
attribute vec3 aFwd; attribute vec2 aRoad; attribute vec4 aLoc; attribute float aHaz;
varying vec3 vW, vN, vF; varying vec2 vR; varying vec4 vL; varying float vHz;
void main(){
  vec3 p = position, n = normal; collapse(p, n, 0.0);
  vW = p; vN = n; vF = aFwd; vR = aRoad; vL = aLoc; vHz = aHaz;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const ROAD_FRAG = COMMON + PBR + /* glsl */`
uniform sampler2D tRoad;
uniform vec3 uGanP[3], uGanF[3], uGanR[3], uGanC[3], uGanD[3];
uniform vec4 uCarP[6], uCarC[6]; uniform vec3 uCarF[6]; uniform float uHead;
varying vec3 vW, vN, vF; varying vec2 vR; varying vec4 vL; varying float vHz; varying float vCrack, vAge;
float aa(float d, float w){ return smoothstep(w, -w, d); }
void main(){
  vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
  vec3 up = normalize(vN), F = normalize(vF - up*dot(vF, up)), R0 = cross(F, up);
  if (dot(V, up) < -0.01) { gNrm = -up; gMask = 1.0; gl_FragColor = vec4(applyFog(vec3(0.02,0.018,0.02) + uChasm*0.12, vW), 1.0); return; }
  vec4 tx = texture2D(tRoad, vR*vec2(0.21, 0.21));
  vec4 nz = texture2D(tNoise, vR*vec2(0.031, 0.013));
  float grain = tx.a, twin = vL.w;
  // --- albedo: patched asphalt, tyre-polished lanes, repair strips
  float lane = abs(fract((vR.x+9.0)/6.0)-0.5);
  vec3 alb = uRoadAlb*(0.55+0.95*grain)*(0.75+0.6*nz.g);
  alb *= 1.0 + 0.25*(1.0-uWet)*(nz.r-0.5);                                     // dusty, sun-bleached patches on dry stages
  alb *= 1.0 - 0.30*exp(-pow((lane-0.20)*9.0, 2.0));
  float puddle = smoothstep(0.50, 0.66, nz.r + 0.10*(0.5-lane))*uWet;
  // --- paint
  float fw = fwidth(vR.x)+0.002, worn = smoothstep(0.30, 0.55, grain*0.5 + nz.b*0.6 + 0.1), pl = 0.0;
  if (twin < 0.5) {
    pl = max(aa(abs(abs(vR.x)-3.0)-0.075, fw)*step(fract(vR.y/12.0), 0.42), aa(abs(abs(vR.x)-8.35)-0.09, fw));
  } else pl = aa(abs(abs(vR.x)-4.4)-0.09, fw);
  float paint = pl*worn;
  alb = mix(alb, vec3(0.62,0.64,0.70), paint);
  vec3 emi = vec3(0.10,0.11,0.13)*paint;
  // hazard chevrons ahead of failing decks
  if (vHz > 0.1) {
    float hz = vHz > 0.75 ? 1.0 : 0.0;
    float ch = fract((vR.y - abs(fract((vR.x+9.0)/6.0)-0.5)*7.0*(hz*2.0-1.0))/6.0 - uTime*(hz>0.5 ? 0.0 : 2.0));
    float w = fwidth(vR.y)/6.0, st = smoothstep(0.0, w+0.01, ch)*smoothstep(0.30+w, 0.30, ch);
    if (hz > 0.5) emi += vec3(2.6,0.62,0.04)*st*0.55*worn*(0.6+0.4*sin(uTime*9.0))*vCrackGate(vCrack);
  }
  // --- wet normal
  vec2 nm = (tx.xy*2.0-1.0)*mix(0.42, 0.035, puddle);
  nm += (texture2D(tNoise, vR*0.35+uTime*0.05).gb-0.5)*0.035*puddle;
  nm *= 1.0/(1.0+dist*0.012);
  vec3 N = normalize(up + R0*nm.x + F*nm.y);
  // rain-darkened asphalt with a thin water film: rougher between lanes, mirror-smooth in puddles
  float rough = specAA(N, mix(mix(mix(tx.b*0.62, 0.34, paint*0.6), 0.06, puddle), 0.16 + 0.1*tx.b, uIce*(1.0-paint)) + 0.18*(1.0-uWet)*(1.0-uIce)); alb *= 1.0 - 0.35*puddle;
  float nv = clamp(dot(N, V), 0.02, 1.0); vec2 ab = dfg(rough, nv); float refl = 0.04*ab.x + ab.y;
  vec3 R = reflect(-V, N); float ru = dot(R, up); if (ru < 0.015) { R += up*(0.015-ru); R = normalize(R); }
  vec3 L = envL(normalize(mix(R, N, rough*rough*rough*rough)), rough);
  vec3 dif = vec3(0.0);
  // --- analytic planar reflections of the next gantries
  if (twin < 0.5) for (int i=0;i<3;i++){
    float dn = dot(R, uGanF[i]), t = dot(uGanP[i]-vW, uGanF[i])/(abs(dn)<1e-3?1e-3:dn);
    if (t < 0.0 || t > 420.0) { continue; }
    vec3 h = vW + R*t - uGanP[i]; float x = dot(h, uGanR[i]), y = dot(h, cross(uGanR[i], uGanF[i]));
    float sy = 0.20 + rough*t*0.09, sx = 0.16 + rough*t*0.035;
    float bar = exp(-pow((y-9.75)/sy, 2.0))*smoothstep(10.2, 9.2, abs(x))*min(1.0, 0.55/sy);
    float post = exp(-pow((abs(x)-10.1)/sx, 2.0))*smoothstep(-0.5,0.8,y)*smoothstep(10.2+sy, 9.0, y)*min(1.0, 0.45/sx);
    float fade = exp(-t*0.0055);
    L += (uGanC[i]*bar + uGanD[i]*post)*2.8*fade;
    vec3 toG = uGanP[i] + cross(uGanR[i], uGanF[i])*9.6 - vW; float g2 = dot(toG,toG);
    dif += uGanC[i]*22.0/(60.0+g2)*max(dot(normalize(toG), N), 0.0);
  }
  // --- neon rail reflection + glow spill
  float side = dot(R, R0) > 0.0 ? 1.0 : -1.0, hw = twin > 0.5 ? 5.2 : 9.2;
  float dl = (side*hw - vR.x)/ (dot(R, R0) + side*1e-3), hy = dl*dot(R, up), sr = 0.13 + rough*dl*0.05;
  vec3 rc = side < 0.0 ? uNeonA : uNeonB;
  L += rc*exp(-pow((hy-0.9)/sr, 2.0))*min(1.0, 0.22/sr)*1.9*exp(-dl*0.012);
  dif += uNeonA*0.10/(0.35+pow(vR.x+hw, 2.0)) + uNeonB*0.10/(0.35+pow(hw-vR.x, 2.0));
  // --- cars: soft ambient occlusion under the floor, tail-light + underglow reflections, headlights
  float sh = 1.0;
  if (twin < 0.5) for (int i=0;i<6;i++){
    vec3 v = uCarP[i].xyz - vW; float d2 = dot(v,v); if (d2 > 9000.0) continue;
    vec3 cf = uCarF[i]; vec3 cr = cross(cf, up);
    float lx = -dot(v, cr), lz = -dot(v, cf), ly = max(uCarP[i].w, 0.0);
    float sft = 0.35 + ly*0.35;
    sh *= 1.0 - 0.78/(1.0+ly*0.55)*smoothstep(1.02+sft, 0.75, abs(lx))*smoothstep(2.3+sft, 1.8, abs(lz));
    vec3 tp = v - cf*2.25 + up*0.70; float tc = dot(tp, R);
    if (tc > 0.0) { vec3 q = tp - R*tc; float qx = max(abs(dot(q, cr))-0.8, 0.0), qy = dot(q, up), s1 = 0.10+rough*tc*0.05, s2 = 0.13+rough*tc*0.16;
      L += uCarC[i].rgb*uCarC[i].a*exp(-(qx*qx)/(s1*s1) - (qy*qy)/(s2*s2))*min(1.0, 0.45/s2)*2.2; }
    float ax = max(abs(lx)-0.7, 0.0), az = max(abs(lz)-1.7, 0.0);
    dif += uCarC[i].rgb*(0.5/(1.0+ly))*exp(-(ax*ax+az*az)*1.1);
    dif += uCarC[i].rgb*uCarC[i].a*0.35*exp(-(lx*lx*0.35 + pow(lz+3.3,2.0)*0.22));
    // headlight pools
    float hzf = lz-2.2; if (hzf > 0.0) { float wd = 0.55+0.13*hzf; float hl = (exp(-pow((lx-0.65)/wd,2.0))+exp(-pow((lx+0.65)/wd,2.0)))*smoothstep(0.0,3.5,hzf)*exp(-hzf*0.045);
      vec3 hc = vec3(1.0,1.05,1.25)*hl*(i==0 ? 2.1*uHead : 0.8); dif += hc; L += hc*0.05*rough; }
  }
  float nl = max(dot(N, uKeyDir), 0.0); vec3 key = (alb/PI*nl + ggx(N, V, uKeyDir, vec3(0.04), rough)*keySpec(rough))*uKeyCol*(nl > 0.0 ? moonShadow(vW, up) : 0.0)*0.95;
  gSpec = L*refl*mix(0.45, 1.0, sh); gRough = rough; gNrm = N; gMask = 1.0;
  vec3 col = alb*(envL(N, 1.0)*1.9 + dif*1.6)*sh + key*mix(0.35, 1.0, sh) + gSpec + emi;
  // --- fault cracks: slab seams + branching fissures
  float ck = clamp(vCrack + uCrackBase*smoothstep(0.42,0.62,nz.a), 0.0, 1.0);
  vec2 l2 = min(vL.xy, 1.0-vL.xy)*vec2(vL.z, 8.0); float ed = min(l2.x, l2.y) + (tx.a-0.5)*0.35;
  float jn = 1.0 - 0.6*smoothstep(0.10, 0.0, ed)*exp(-dist*0.03); col *= jn; gSpec *= jn;
  if (ck > 0.004) {
    float w = 0.05 + 0.34*ck*ck, seam = smoothstep(w, 0.0, ed);
    float n1 = texture2D(tNoise, vR*0.055+0.3).r, n2 = texture2D(tNoise, vR*0.10).a;
    float fis = max(smoothstep(0.012+0.05*ck, 0.0, abs(n1-0.5)), smoothstep(0.035*ck, 0.0, abs(n2-0.47))*ck);
    float fl = 0.75+0.25*sin(uTime*7.0+vR.y*0.6+n1*20.0), g = max(seam, fis)*ck*fl;
    float open = clamp(max(smoothstep(w*2.4,0.0,ed), fis)*ck, 0.0, 0.9); col = mix(col, vec3(0.004), open); gSpec *= 1.0-open;
    col += magma(g*0.75) + vec3(0.55,0.10,0.01)*ck*ck*(exp(-ed*2.2)*0.6 + 0.10);
  }
  if (vAge > 0.0) col += vec3(1.0,0.22,0.03)*0.10*smoothstep(0.0,0.6,vAge);
  gl_FragColor = vec4(applyFog(col, vW), 1.0);
}`.replace('void main(){', 'float vCrackGate(float c){ return 0.45+0.75*c; }\nvoid main(){');
const STR_VERT = COMMON + COLLAPSE_VERT + /* glsl */`
attribute vec3 aCol; attribute vec4 aEmi; attribute float aKind;
varying vec3 vW, vN, vO, vC; varying vec4 vE;
void main(){
  vec3 p = position, n = normal; collapse(p, n, aKind);
  vO = position; vW = p; vN = n; vC = aCol; vE = aEmi;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const STR_DEPTH = COMMON + COLLAPSE_VERT + 'attribute float aKind; void main(){ vec3 p = position, n = normal; collapse(p, n, aKind); gl_Position = projectionMatrix*viewMatrix*vec4(p, 1.0); }';
const STR_FRAG = COMMON + PBR + /* glsl */`
varying vec3 vW, vN, vO, vC; varying vec4 vE; varying float vCrack, vAge;
void main(){
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW); if (dot(N,V) < 0.0) N = -N;
  float m = floor(vE.w + 0.5); vec3 col, No = normalize(cross(dFdx(vO), dFdy(vO)));   // rest-pose face normal: maps stay glued while a piece tumbles
  vec2 uv = abs(No.y) > 0.6 ? vO.xz : vec2(vO.x+vO.z, vO.y);
  if (m == 1.0) {                                   // neon tube
    float fl = vCrack > 0.5 ? step(0.35, h11(floor(uTime*18.0)+floor(vO.x*0.1))) : 1.0;
    col = vE.rgb*(0.92+0.08*sin(uTime*3.0+vO.z*0.2))*mix(1.0, 0.35+fl, vCrack);
  } else if (m == 3.0) {                            // launch ramp chevrons (road-space uv rebuilt from interpolated s)
    float ch = fract(vC.y*4.0 - abs(vC.x)*1.3 - uTime*2.6), w = fwidth(vC.y)*4.0+0.02;
    float st = smoothstep(0.0,w,ch)*smoothstep(0.42+w,0.42,ch);
    vec4 t = surf(1.0, uv*0.5); vec3 Nb = bend(N, t.xy*2.0-1.0, 0.7);
    col = shade(vec3(0.05,0.052,0.065)*(0.5+t.a), 0.0, t.b*0.55, Nb, N, V, vW, 1.0, vec3(0.0), vec3(0.0)) + mix(vec3(0.05,1.1,2.4), vec3(3.2,0.25,1.7), vC.y)*st*smoothstep(1.0,0.9,abs(vC.x));
  } else if (m == 4.0) {                            // LED sign: scrolling chevrons
    vec2 g = vO.xz*3.0; float sc = fract((vO.y*2.0 + abs(fract((vO.x+vO.z)*0.35)-0.5)*3.0) - uTime*0.9 + vE.x*0.37);
    float px = smoothstep(0.1,0.3,fract(vO.y*7.0))*0.8+0.2;
    col = shade(vec3(0.012), 0.0, 0.12, N, N, V, vW, 1.0, vec3(0.0), vec3(0.0)) + vC*(0.35 + 2.2*step(0.62, sc))*px;   // LEDs behind a glass face
  } else if (m == 5.0) {                            // finish banner
    float c = step(0.5, fract(vO.x*0.5+vO.z*0.5 - uTime*0.35))*1.0; float y = step(0.5, fract(vO.y*0.9));
    col = shade(vec3(0.012), 0.0, 0.12, N, N, V, vW, 1.0, vec3(0.0), vec3(0.0)) + mix(vec3(0.0), vec3(2.2,2.2,2.6), abs(c-y));
  } else if (m == 6.0) {
    vec2 q = floor(vec2(vO.x*0.9, vO.z*0.9)); col = shade(mix(vec3(0.02), vec3(0.75), mod(q.x+q.y, 2.0)), 0.0, 0.32, N, N, V, vW, 1.0, vec3(0.0), vec3(0.25)) + 0.35*mod(q.x+q.y, 2.0);
  } else {                                          // concrete / steel
    float steel = step(vC.b, 0.095), rust = step(0.15, vC.r)*step(vC.b, 0.07);
    vec4 nz = texture2D(tNoise, uv*0.09), t = surf(steel, uv*mix(0.25, 0.42, steel)), t2 = surf(0.0, uv*1.3);
    vec2 nm = (t.xy*2.0-1.0) + (t2.xy*2.0-1.0)*0.45*(1.0-steel);
    vec3 a = vC*(0.35+1.05*t.a+0.35*nz.r), Nb = bend(N, nm, steel > 0.5 ? 0.8 : 1.0);
    a *= mix(vec3(1.0), uRoadAlb/max(max(uRoadAlb.r, uRoadAlb.g), max(uRoadAlb.b, 1e-3)), 0.45)*mix(1.0, 2.2, uIce);   // stage-tinted concrete
    float streak = smoothstep(0.52,0.7,texture2D(tNoise, vec2(uv.x*0.16, uv.y*0.02)).r); a *= 1.0-0.35*streak;   // rain streaks
    float bare = steel*(1.0-rust)*smoothstep(0.74,0.95,nz.b)*0.55;                            // paint scuffed back to metal
    float wet = smoothstep(0.55,0.95,N.y);
    float r = clamp(t.b*mix(1.0, 0.95, steel) - 0.14*streak, 0.12, 1.0)*mix(1.0, 0.50, wet);   // rain pools on upward faces
    a = mix(a, vec3(0.30,0.30,0.33), bare); if (rust > 0.5) r = 0.85;
    vec3 neon = (uNeonA*max(-N.x,0.0) + uNeonB*max(N.x,0.0))*0.12;
    col = shade(a*(1.0-0.25*wet), bare, r, Nb, N, V, vW, 1.0, vec3(0.0), neon + uChasm*(0.45*max(-N.y,0.0) + 0.12*(1.0-abs(N.y))));
    if (m == 2.0) {                                 // fracture faces run hot
      float n1 = texture2D(tNoise, uv*0.17).r, v = smoothstep(0.11*vCrack+0.01, 0.0, abs(n1-0.5));
      float hot = vCrack*(vAge > 0.0 ? exp(-vAge*0.45) : 1.0);
      col += magma(v*hot*0.62) + vec3(0.9,0.17,0.02)*hot*0.20;
    }
  }
  gl_FragColor = vec4(applyFog(col, vW), 1.0);
}`;
