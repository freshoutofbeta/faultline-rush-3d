// Pure track maths + layout data. No THREE, no DOM: shared by the simulation,
// the mesh builders, and headless balance tests. The layout belongs to the active stage
// (stages.js); setStage() rewrites these live bindings and arrays in place.
import { STAGES, stageById } from './stages.js';
export let LEN = 3200;            // race distance (m)
export const HALF = 9;            // half road width (m)
export const ROW = 8;             // slab row length (m)
export const S0 = -88;            // first metre of built deck
export let S1 = 3640;             // last metre of built deck
export const COLS = [-9, -3, 3, 9];
export const SECTORS = [];
export const sectorAt = (s) => (s < SECTORS[1].s0 ? 0 : s < SECTORS[2].s0 ? 1 : 2);

// [start, end, degrees] (positive = right)
const TURNS = [];

// Full-width chasms: each is preceded by a launch ramp covering lat +- hw.
export const RAMP_LEN = 16;
export const GAPS = [];
// Partial collapses: one column of slabs drops as the player approaches.
export const HOLES = [];
export const HOLE_WARN = 230, HOLE_DROP = 125; // player distance at which cracks show / slabs drop

export const GANTRY_STEP = 96, GANTRY_H = 9.6;
export const GANTRIES = [];
export let STAGE = STAGES[0];

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const smoother = (t) => { t = clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };
const headingFn = (s) => { let h = 0; for (const [a, b, d] of TURNS) h += d * smoother((s - a) / (b - a)); return (h * Math.PI) / 180; };
let EL = [11, 150, 0, 4, 61, 1.3];
const elevFn = (s) => smooth(-20, 240, s) * (EL[0] * Math.sin(s / EL[1] + EL[2]) + EL[3] * Math.sin(s / EL[4] + EL[5])) * (1 - 0.7 * smooth(LEN - 110, LEN + 100, s));

const DS = 2, A = S0 - 60;
let N = 0, X, Y, Z, H, P, K, B;
function buildTables() {
  N = Math.ceil((S1 + 60 - A) / DS) + 1;
  X = new Float64Array(N); Y = new Float64Array(N); Z = new Float64Array(N);
  H = new Float64Array(N); P = new Float64Array(N); K = new Float64Array(N); B = new Float64Array(N);
  let x = 0, z = 0;
  for (let i = 0; i < N; i++) {
    const s = A + i * DS;
    H[i] = headingFn(s); Y[i] = elevFn(s);
    P[i] = Math.atan((elevFn(s + 1) - elevFn(s - 1)) / 2);
    K[i] = (headingFn(s + 1) - headingFn(s - 1)) / 2;
    B[i] = clamp(K[i] * 38, -0.38, 0.38);
    X[i] = x; Z[i] = z;
    const hm = headingFn(s + DS / 2), pm = Math.cos(Math.atan((elevFn(s + DS) - elevFn(s)) / DS));
    x += Math.sin(hm) * DS * pm; z -= Math.cos(hm) * DS * pm;
  }
}

// Switch the active layout. Arrays keep their identity so every importer sees the new stage.
export function setStage(id) {
  const st = stageById(id) || STAGES[0], L = st.layout;
  STAGE = st; LEN = L.len; S1 = L.len + 440; EL = L.elev.slice();
  const fill = (arr, src) => { arr.length = 0; for (const x of src) arr.push(Array.isArray(x) ? x.slice() : { ...x }); };
  fill(TURNS, L.turns); fill(GAPS, L.gaps); fill(HOLES, L.holes);
  SECTORS.length = 0;
  L.sectors.forEach(([name, end], i) => SECTORS.push({ name, s0: i ? SECTORS[i - 1].s1 : 0, s1: i === 2 ? LEN : end }));
  GANTRIES.length = 0;
  for (let s = 48, k = 0; s < S1 - 40; s += GANTRY_STEP, k++) {
    if (GAPS.some((g) => s > g.s0 - 24 && s < g.s0 + 92 && s < LEN)) continue;
    if (Math.abs(s - LEN) < 40) continue;
    GANTRIES.push({ s, k, sector: sectorAt(s) });
  }
  GANTRIES.push({ s: LEN, k: 99, sector: 2, finish: true });
  GANTRIES.sort((a, b) => a.s - b.s);
  buildTables();
  return st;
}
setStage('canyon');
const at = (arr, s) => { const u = clamp(((Number.isFinite(s) ? s : 0) - A) / DS, 0, N - 1.001), i = u | 0, f = u - i; return arr[i] + (arr[i + 1] - arr[i]) * f; };
export const curv = (s) => at(K, s);
export const elev = (s) => at(Y, s);
export const headingAt = (s) => at(H, s);
export const pitchAt = (s) => at(P, s);

// Orthonormal frame at s. Fills o with p (pos), f (forward), r (right), u (up).
export const newFrame = () => ({ px: 0, py: 0, pz: 0, fx: 0, fy: 0, fz: -1, rx: 1, ry: 0, rz: 0, ux: 0, uy: 1, uz: 0 });
export function frame(s, o) {
  const h = at(H, s), p = at(P, s), b = at(B, s);
  o.px = at(X, s); o.py = at(Y, s); o.pz = at(Z, s);
  const cp = Math.cos(p), sp = Math.sin(p), ch = Math.cos(h), sh = Math.sin(h);
  o.fx = sh * cp; o.fy = sp; o.fz = -ch * cp;
  // unbanked right (r0) and up (u0 = r0 x f)
  const ux = -sp * sh, uy = cp, uz = sp * ch, cb = Math.cos(b), sb = Math.sin(b);
  // right turn (b>0) drops the right-hand edge
  o.rx = ch * cb - ux * sb; o.ry = -uy * sb; o.rz = sh * cb - uz * sb;
  o.ux = ux * cb + ch * sb; o.uy = uy * cb; o.uz = uz * cb + sh * sb;
  return o;
}
// Height of the drivable surface above the deck (ramps only).
export function rampHeight(s, lat, pad = 0.6) {
  if (!Number.isFinite(s) || !Number.isFinite(lat)) return 0;
  for (const g of GAPS) {
    if (s < g.s0 - RAMP_LEN || s >= g.s0) continue;
    if (Math.abs(lat - g.lat) > g.hw + pad) return 0;
    return g.h * Math.pow((s - g.s0 + RAMP_LEN) / RAMP_LEN, 1.7);
  }
  return 0;
}
export const rampSlope = (g) => (1.7 * g.h) / RAMP_LEN;
// Analytic tangent, including the last fraction of a metre before takeoff.
export function rampPitch(s, lat) {
  if (!rampHeight(s, lat)) return 0;
  const g = GAPS.find((g) => s >= g.s0 - RAMP_LEN && s < g.s0);
  return Math.atan(rampSlope(g) * Math.pow((s - g.s0 + RAMP_LEN) / RAMP_LEN, 0.7));
}
