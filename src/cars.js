// Procedural cyber-arcade cars: lofted wedge hulls, glass canopy, wings, lights, spinning wheels.
import * as THREE from '../vendor/three.module.js';
import { COMMON, mat, ADD, U, MOVERS } from './shaders.js';
import { PBR } from './pbr.js';
import { frame, newFrame, GANTRY_STEP } from './trackdata.js';

const T_PAINT = 0, T_TRIM = 1, T_GLASS = 2, T_HEAD = 3, T_TAIL = 4, T_ACC = 5, T_RIM = 6;
// Smooth normals across shallow edges, keep hard creases: panels read as curved sheet metal.
function crease(g, cos = 0.80) {
  const p = g.attributes.position.array, t = g.attributes.aT.array, n = p.length / 9, fn = [], at = new Map(), out = new Float32Array(p.length), a = new THREE.Vector3(), b = new THREE.Vector3(), o = new THREE.Vector3();
  const key = (i) => `${Math.round(p[i * 3] * 2000)},${Math.round(p[i * 3 + 1] * 2000)},${Math.round(p[i * 3 + 2] * 2000)},${t[i]}`;
  for (let f = 0; f < n; f++) {
    o.fromArray(p, f * 9); a.fromArray(p, f * 9 + 3).sub(o); b.fromArray(p, f * 9 + 6).sub(o); const c = new THREE.Vector3().crossVectors(a, b); fn.push([c, c.clone().normalize()]);
    for (let j = 0; j < 3; j++) { const k = key(f * 3 + j); if (!at.has(k)) at.set(k, new Set()); at.get(k).add(f); }
  }
  for (let v = 0; v < n * 3; v++) { const me = fn[(v / 3) | 0][1]; o.set(0, 0, 0); for (const f of at.get(key(v))) if (fn[f][1].dot(me) > cos) o.add(fn[f][0]); if (o.lengthSq() < 1e-12) o.copy(me); o.normalize().toArray(out, v * 3); }
  g.setAttribute('normal', new THREE.BufferAttribute(out, 3)); return g;
}
class B {   // triangle builder with barycentrics for the hologram ghost
  constructor() { this.p = []; this.t = []; this.b = []; }
  tri(a, b, c, t) { this.p.push(...a, ...b, ...c); this.t.push(t, t, t); this.b.push(1, 0, 0, 0, 1, 0, 0, 0, 1); }
  quad(a, b, c, d, t) { this.tri(a, b, c, t); this.tri(a, c, d, t); }
  box(x, y, z, w, h, l, t, o = {}) {  // o: shear front/rear tops, taper
    const { tx = 1, tz = 1, dz = 0, dyf = 0, rx = 0 } = o, P = [];
    for (const j of [-1, 1]) for (const k of [-1, 1]) for (const i of [-1, 1]) {
      let px = (i * w) / 2 * (j > 0 ? tx : 1), py = (j * h) / 2 + (k < 0 ? dyf : 0), pz = (k * l) / 2 * (j > 0 ? tz : 1) + (j > 0 ? dz : 0);
      if (rx) { const c = Math.cos(rx), s = Math.sin(rx); [px, py] = [px * c - py * s, px * s + py * c]; }
      P.push([x + px, y + py, z + pz]);
    }
    const q = (a, b, c, d) => this.quad(P[a], P[b], P[c], P[d], t);
    q(1, 0, 4, 5); q(2, 3, 7, 6); q(0, 2, 6, 4); q(3, 1, 5, 7); q(4, 6, 7, 5); q(0, 1, 3, 2);
  }
  loft(st, t) {   // st: [{z, pts:[[x,y]...] closed ring}]
    for (let i = 0; i < st.length - 1; i++) { const A = st[i], C = st[i + 1], n = A.pts.length;
      for (let j = 0; j < n; j++) { const k = (j + 1) % n, a = [...A.pts[j], A.z], b = [...A.pts[k], A.z], c = [...C.pts[k], C.z], d = [...C.pts[j], C.z]; this.quad(a, d, c, b, typeof t === 'function' ? t(i, j) : t); } }
    for (const [s, f] of [[st[0], 1], [st[st.length - 1], 0]]) { const n = s.pts.length; for (let j = 1; j < n - 1; j++) { const a = [...s.pts[0], s.z], b = [...s.pts[j], s.z], c = [...s.pts[j + 1], s.z]; f ? this.tri(a, b, c, typeof t === 'function' ? T_TRIM : t) : this.tri(a, c, b, typeof t === 'function' ? T_TRIM : t); } }
  }
  geo() {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('aT', new THREE.Float32BufferAttribute(this.t, 1)); g.setAttribute('aB', new THREE.Float32BufferAttribute(this.b, 3));
    return crease(g);
  }
}
// symmetrical ring from half profile (bottom centre -> top centre), counter-clockwise seen from the front
const ring = (h) => { const r = h.map(([x, y]) => [x, y]), l = h.slice().reverse().filter(([x]) => x > 1e-4).map(([x, y]) => [-x, y]); return [...r, ...l]; };

function bodyGeo(kind) {
  const b = new B(), wide = kind === 'BLOCKER' ? 1.06 : kind === 'SPRINTER' ? 0.95 : 1, low = kind === 'SPRINTER' ? 0.93 : 1;
  // station: z, half width, sill y, waist y, shoulder y, shoulder x, deck y, deck x
  const S = [
    [-2.42, 0.60, 0.20, 0.27, 0.33, 0.52, 0.35, 0.30],
    [-2.18, 0.88, 0.14, 0.30, 0.44, 0.80, 0.43, 0.44],
    [-1.75, 0.98, 0.13, 0.34, 0.62, 0.90, 0.50, 0.52],
    [-1.25, 1.00, 0.13, 0.36, 0.70, 0.90, 0.57, 0.55],
    [-0.75, 0.93, 0.13, 0.34, 0.62, 0.84, 0.66, 0.58],
    [0.00, 0.89, 0.13, 0.32, 0.66, 0.82, 0.72, 0.60],
    [0.60, 0.95, 0.13, 0.36, 0.76, 0.88, 0.78, 0.60],
    [1.15, 1.04, 0.14, 0.40, 0.86, 0.94, 0.83, 0.62],
    [1.70, 1.05, 0.18, 0.44, 0.88, 0.95, 0.86, 0.66],
    [2.12, 0.99, 0.32, 0.50, 0.85, 0.92, 0.87, 0.70],
  ].map(([z, w, sy, wy, hy, hx, dy, dx]) => ({ z, pts: ring([[0, sy], [w * 0.9 * wide, sy], [w * wide, wy], [hx * wide, hy * low], [dx * wide, dy * low], [0, (dy + 0.02) * low]]) }));
  b.loft(S, (i, j) => (j === 0 || j === 9 ? T_TRIM : (j === 1 || j === 8) ? T_TRIM : T_PAINT));
  // canopy
  const C = [[-1.02, 0.42, 0.58, 0.60, 0.20], [-0.50, 0.60, 0.64, 0.86, 0.40], [0.02, 0.64, 0.68, 1.10, 0.42], [0.50, 0.63, 0.72, 1.14, 0.40], [1.05, 0.56, 0.78, 1.03, 0.34], [1.72, 0.40, 0.82, 0.88, 0.24]]
    .map(([z, w, y0, y1, tw]) => ({ z, pts: ring([[0, y0 * low], [w, y0 * low], [w * 0.93, (y0 + (y1 - y0) * 0.35) * low], [tw, y1 * low], [0, (y1 + 0.015) * low]]) }));
  b.loft(C, (i, j) => (i >= 3 && (j === 3 || j === 4) ? T_PAINT : T_GLASS));
  // roof fin + louvres
  b.box(0, 1.10 * low, 1.05, 0.05, 0.16, 0.9, T_PAINT, { tz: 0.5, dz: 0.2 });
  for (let i = 0; i < 4; i++) b.box(0, (0.985 - i * 0.045) * low, 1.32 + i * 0.16, 0.52 - i * 0.05, 0.03, 0.07, T_TRIM);
  for (const s of [-1, 1]) {
    // side intake + blade + neon skirt
    b.box(s * 0.90 * wide, 0.55, 0.62, 0.16, 0.26, 0.62, T_TRIM, { tz: 0.7 });
    b.box(s * 1.0 * wide, 0.115, 0.0, 0.12, 0.05, 1.75, T_TRIM); b.box(s * 1.045 * wide, 0.155, 0.02, 0.03, 0.035, 1.65, T_ACC);
    // headlights: raked slits + DRL tick
    b.box(s * 0.62 * wide, 0.475, -2.02, 0.46, 0.05, 0.16, T_HEAD, { rx: s * 0.10 }); b.box(s * 0.62 * wide, 0.375, -2.30, 0.40, 0.045, 0.10, T_HEAD, { rx: s * 0.16 }); b.box(s * 0.885 * wide, 0.33, -2.16, 0.04, 0.20, 0.08, T_HEAD, { rx: s * -0.2 });
    // mirrors
    b.box(s * 0.80, 0.90 * low, -0.42, 0.20, 0.07, 0.10, T_PAINT); b.box(s * 0.70, 0.84 * low, -0.40, 0.10, 0.03, 0.05, T_TRIM);
    // tail signature: long blade that kicks down at the corner
    b.box(s * 0.50 * wide, 0.735, 2.15, 0.88, 0.05, 0.05, T_TAIL); b.box(s * 0.93 * wide, 0.655, 2.13, 0.05, 0.20, 0.05, T_TAIL, { rx: s * 0.25 });
    // exhausts
    b.box(s * 0.26, 0.50, 2.16, 0.22, 0.12, 0.12, T_TRIM); b.box(s * 0.26, 0.50, 2.20, 0.15, 0.065, 0.06, T_ACC);
    // wheel arches
    for (const z of [-1.42, 1.42]) { const r = z > 0 ? 0.47 : 0.45, x0 = s * 0.80 * wide, x1 = s * 1.012 * wide * (z > 0 ? 1.03 : 0.985), n = 10; for (let k = 0; k < n; k++) { const a = Math.PI * k / n, c = Math.PI * (k + 1) / n, P = (t, x) => [x, 0.36 + Math.sin(t) * r, z + Math.cos(t) * r], o = [x1, 0.30, z]; b.quad(P(a, x0), P(a, x1), P(c, x1), P(c, x0), T_TRIM); s > 0 ? b.tri(o, P(c, x1), P(a, x1), T_TRIM) : b.tri(o, P(a, x1), P(c, x1), T_TRIM); } }
  }
  // rear fascia, diffuser, splitter
  b.box(0, 0.62, 2.13, 1.60 * wide, 0.17, 0.04, T_TRIM); b.box(0, 0.30, 2.05, 1.62 * wide, 0.22, 0.34, T_TRIM, { tz: 0.6 });
  for (let i = -2; i <= 2; i++) b.box(i * 0.32, 0.24, 2.18, 0.035, 0.24, 0.42, T_TRIM);
  b.box(0, 0.12, -2.28, 1.72 * wide, 0.035, 0.52, T_TRIM); b.box(0, 0.24, -2.40, 0.9, 0.10, 0.08, T_TRIM);
  // wings by class
  if (kind === 'SPRINTER') {
    for (const s of [-1, 1]) { b.box(s * 0.72, 1.02, 1.92, 0.05, 0.42, 0.62, T_PAINT, { tz: 0.55, dz: 0.22, rx: s * -0.22 }); b.box(s * 0.785, 1.235, 2.09, 0.03, 0.03, 0.34, T_ACC); }
  } else if (kind === 'BLOCKER') {
    b.box(0, 1.02, 2.02, 2.0 * wide, 0.06, 0.42, T_PAINT, { dyf: -0.05 }); for (const s of [-1, 1]) { b.box(s * 1.02 * wide, 0.98, 2.0, 0.05, 0.30, 0.56, T_TRIM); b.box(s * 0.55, 0.93, 2.0, 0.06, 0.18, 0.22, T_TRIM); }
    b.box(0, 1.055, 2.24, 1.9 * wide, 0.03, 0.03, T_ACC); b.box(0, 0.27, -2.44, 1.5, 0.16, 0.14, T_TRIM);
  } else {
    const h = kind === 'HERO' ? 1.20 : 1.12;
    b.box(0, h, 2.06, 1.94, 0.05, 0.40, T_PAINT, { dyf: -0.045 }); b.box(0, h + 0.03, 2.27, 1.84, 0.028, 0.028, T_ACC);
    for (const s of [-1, 1]) { b.box(s * 0.98, h - 0.04, 2.04, 0.04, 0.24, 0.52, T_PAINT, { tz: 0.7, dz: 0.08 }); b.box(s * 0.48, h - 0.17, 1.98, 0.05, 0.34, 0.24, T_TRIM, { dz: 0.12 }); }
    if (kind === 'SHUNTER') for (const s of [-1, 0, 1]) b.box(s * 0.55, 0.28, -2.52, 0.10, 0.10, 0.34, T_TRIM, { tx: 0.3 });
  }
  return b.geo();
}
function wheelGeo(r, w) {
  const b = new B(), n = 18, P = (a, rr, x) => [x, Math.sin(a) * rr, Math.cos(a) * rr];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 6.2832, c = ((i + 1) / n) * 6.2832;
    b.quad(P(a, r, -w), P(a, r, w), P(c, r, w), P(c, r, -w), T_TRIM);
    for (const s of [-1, 1]) {
      const x = s * w, f = (p, q, u, v, t) => (s > 0 ? b.quad(p, q, u, v, t) : b.quad(v, u, q, p, t));
      f(P(a, r, x), P(a, r * 0.80, x * 1.02), P(c, r * 0.80, x * 1.02), P(c, r, x), T_TRIM);
      f(P(a, r * 0.80, x * 1.02), P(a, r * 0.72, x), P(c, r * 0.72, x), P(c, r * 0.80, x * 1.02), T_RIM);
      const spoke = i % 3 === 0; f(P(a, r * 0.72, x * (spoke ? 0.97 : 0.6)), P(a, r * 0.12, x * (spoke ? 0.9 : 0.6)), P(c, r * 0.12, x * (spoke ? 0.9 : 0.6)), P(c, r * 0.72, x * (spoke ? 0.97 : 0.6)), spoke ? T_PAINT : T_TRIM);
    }
  }
  return b.geo();
}

const VERT = `attribute float aT; attribute vec3 aB; uniform mat4 uPrevM; varying vec3 vW, vN, vO, vNo, vBc; varying float vT;
void main(){ vO=position; vNo=normal; vT=aT; vBc=aB; GPREV vec4 w=modelMatrix*vec4(position,1.0); vW=w.xyz; vN=mat3(modelMatrix)*normal; gl_Position=projectionMatrix*viewMatrix*w; }`;
const FRAG = COMMON + PBR + /* glsl */`
uniform mat4 modelMatrix; uniform vec3 uPaint, uAcc, uTail, uFwd, uUp; uniform float uBrake, uCarS, uHot, uGlow, uHero, uWheel;
varying vec3 vW, vN, vO, vNo; varying float vT;
// What a car body sees: the HDRI above the horizon, wet road below, and the fixtures it drives past.
vec3 carEnv(vec3 R, float r){
  float ru = dot(R,uUp), rf = dot(R,uFwd), w = 1.0+5.0*r;
  vec3 c = envL(R, r), road = mix(uFogA,uFogB,0.5)*0.35 + vec3(0.012);
  c = mix(road, c, smoothstep(-0.05-0.7*r*r, 0.05+0.7*r*r, ru));
  if (ru > 0.02) {           // overhead gantries sweep across the bodywork
    float s = uCarS + 9.6*rf/ru, m = abs(mod(s-48.0+${(GANTRY_STEP / 2).toFixed(1)}, ${GANTRY_STEP.toFixed(1)})-${(GANTRY_STEP / 2).toFixed(1)});
    float lat = 9.6*length(R - uUp*ru - uFwd*rf)/ru; c += mix(uNeonA,uNeonB,step(0.5,fract(floor(s/192.0)*0.5)))*exp(-m*m*0.10/(w*w))*smoothstep(11.0,8.0,lat)*1.1/w;
  }
  vec3 rr = cross(uFwd,uUp); float rl = dot(R,rr); c += (rl<0.0?uNeonA:uNeonB)*exp(-pow((ru-0.04)*13.0/w,2.0))*abs(rl)*0.9/w;
  return c;
}
void main(){
  vec3 V = normalize(cameraPosition-vW), Ng = normalize(cross(dFdx(vW),dFdy(vW))); if (dot(Ng,V) < 0.0) Ng = -Ng;
  vec3 N = normalize(vN); if (dot(N,Ng) < 0.0) N = -N;
  float t = floor(vT+0.5); vec3 c;
  if (t >= 3.0) {            // lamps and light guides
    if (t == 3.0) c = vec3(2.9,3.2,4.0); else if (t == 4.0) c = uTail*(1.5+3.2*uBrake+1.2*uHot); else if (t == 5.0) c = uAcc*(1.5+2.5*uHot); else c = uAcc*(0.75+0.8*uHot);
    gNrm = N; gl_FragColor = vec4(applyFog(c*uGlow, vW), 1.0); return;
  }
  // object-space planar mapping keeps the maps fixed to the panel
  vec3 an = abs(vNo), Tu, Tv; vec2 uv; if (an.x > an.y && an.x > an.z) { uv = vO.zy; Tu = modelMatrix[2].xyz; Tv = modelMatrix[1].xyz; } else if (an.y > an.z) { uv = vO.xz; Tu = modelMatrix[0].xyz; Tv = modelMatrix[2].xyz; } else { uv = vO.xy; Tu = modelMatrix[0].xyz; Tv = modelMatrix[1].xyz; }
  vec3 under = uChasm*0.30*max(-dot(N,uUp),0.0); float ao = 0.55+0.45*smoothstep(0.05,0.55,vO.y); if (uWheel > 0.5) ao = 0.75;
  float nv = clamp(dot(N,V), 0.02, 1.0), nl = max(dot(N,uKeyDir),0.0), sh = nl > 0.0 ? moonShadow(vW, Ng) : 0.0;
  vec3 irr = carEnv(N, 1.0) + vec3(0.10,0.10,0.13)*max(dot(N,uUp),0.0);
  if (t == 0.0) {            // two-layer paint: metallic flake base under a polished clear coat
    float st = step(abs(abs(vO.x)-0.20),0.055)*step(0.4,vO.y)*uHero*(1.0-uWheel); vec3 pc = mix(uPaint, uAcc*0.45, st);
    vec4 fk = surf(5.0, uv*5.0), op = surf(5.0, uv*0.9); vec2 f = fk.xy*2.0-1.0;
    vec3 Nb = normalize(N + (Tu*f.x + Tv*f.y)*0.16), Nc = normalize(N + (Tu*dFdx(op.b) + Tv*dFdy(op.b))*0.03);
    float metal = 0.55, rb = 0.42, rc = specAA(Nc, 0.05); vec3 f0 = mix(vec3(0.04), pc, metal), da = pc*(1.0-metal);
    vec2 ab = dfg(rb, nv), cc = dfg(rc, nv); float Fc = 0.04*cc.x + cc.y; vec3 Rb = reflect(-V,Nb), Rc = reflect(-V,Nc);
    gSpec = carEnv(Rc, rc)*Fc*1.15*specOcc(nv, ao, rc);
    c = (da*(irr*ao + under) + carEnv(Rb, rb)*(f0*ab.x+ab.y)*ao)*(1.0-Fc) + gSpec;
    c += ((da/PI*nl + ggx(Nb,V,uKeyDir,f0,rb))*(1.0-Fc))*uKeyCol*sh;
    gRough = rc; gNrm = Nc;
  } else {
    vec3 alb; float r; vec3 Nb = N;
    if (t == 2.0) { alb = vec3(0.004,0.005,0.008); r = 0.035; }                                  // tinted glass
    else if (uWheel > 0.5) { vec4 q = surf(0.0, uv*3.0); alb = vec3(0.018)*(0.6+0.8*q.a); r = 0.82; Nb = normalize(N + (Tu*(q.x*2.0-1.0) + Tv*(q.y*2.0-1.0))*0.6); }   // rubber
    else { vec4 q = surf(4.0, uv*2.5); alb = vec3(0.020,0.020,0.024)*(0.4+1.2*q.a); r = q.b; Nb = normalize(N + (Tu*(q.x*2.0-1.0) + Tv*(q.y*2.0-1.0))*0.35); }              // twill carbon
    r = specAA(Nb, r); nv = clamp(dot(Nb,V), 0.02, 1.0); vec2 ab = dfg(r, nv); vec3 f0 = vec3(t == 2.0 ? 0.05 : 0.04);
    gSpec = carEnv(reflect(-V,Nb), r)*(f0*ab.x+ab.y)*specOcc(nv, ao, r); gRough = r; gNrm = Nb;
    c = alb*(irr*ao + under) + gSpec + (alb/PI*nl + ggx(Nb,V,uKeyDir,f0,r)*keySpec(r))*uKeyCol*sh;
  }
  gMask = 1.0; gSpec *= uGlow;
  gl_FragColor = vec4(applyFog(c*uGlow, vW), 1.0);
}`;
const GHOST_FRAG = COMMON + `varying vec3 vW, vN, vO, vBc; varying float vT; uniform float uFade;
void main(){ vec3 N=normalize(vN),V=normalize(cameraPosition-vW); float f=pow(1.0-abs(dot(N,V)),2.0); vec3 w=fwidth(vBc)*1.2; vec3 e=smoothstep(vec3(0.0),w,vBc); float wire=1.0-min(min(e.x,e.y),e.z);
 float sc=0.6+0.4*sin(vW.y*42.0-uTime*9.0); float d=length(vW-cameraPosition); gl_FragColor=vec4((vec3(0.05,0.75,1.0)*(0.16+f*0.7)*sc+vec3(0.15,1.3,1.6)*wire*0.9)*uFade*smoothstep(3.0,9.0,d)*(1.0+min(d,90.0)*0.012)*exp(-d*0.003),1.0); }`;
const FLAME_VERT = `uniform float uLen; varying vec2 vU; varying vec3 vW; void main(){ vU=uv; vec3 p=position; p.z*=uLen; vec4 w=modelMatrix*vec4(p,1.0); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`;
const FLAME_FRAG = COMMON + `uniform float uPow; uniform vec3 uFl; varying vec2 vU; varying vec3 vW;
void main(){ float v=vU.y, n=texture2D(tNoise, vec2(vU.x*2.0, v*0.7-uTime*3.2)).g; float a=pow(1.0-v,1.6)*smoothstep(0.0,0.05,v)*(0.35+1.3*n)*step(v*0.75, n+0.35); float dia=0.6+0.4*cos(v*26.0);
 vec3 c=mix(vec3(1.7,2.0,3.0), uFl*2.6, smoothstep(0.0,0.22,v)); gl_FragColor=vec4(c*a*dia*uPow*smoothstep(1.5,4.5,length(vW-cameraPosition)),1.0); }`;

const geos = {}; let wheelF, wheelR, flameG;
const lin = (hex) => { const c = new THREE.Color(hex); return new THREE.Vector3(c.r, c.g, c.b); };
const F = newFrame(), M = new THREE.Matrix4(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), eu = new THREE.Euler();

const depthMat = mat({ vertexShader: 'void main(){ gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }', fragmentShader: 'void main(){ gl_FragColor = vec4(1.0); }', side: THREE.DoubleSide });
export class CarView {
  constructor(scene, o, lite) {
    this.o = o; const kind = o.kind; geos[kind] = geos[kind] || bodyGeo(kind); wheelF = wheelF || wheelGeo(0.36, 0.15); wheelR = wheelR || wheelGeo(0.39, 0.19);
    if (!flameG) { flameG = new THREE.CylinderGeometry(0.02, 0.13, 1, 10, 6, true).rotateX(Math.PI / 2).translate(0, 0, 0.5); }
    this.tail = o.tail ? new THREE.Vector3(...o.tail) : new THREE.Vector3(2.0, 0.10, 0.16); this.root = new THREE.Group(); this.body = new THREE.Group(); this.root.add(this.body); scene.add(this.root);
    const g = !!o.ghost; this.u = {
      uPaint: { value: lin(o.color) }, uAcc: { value: lin(o.accent).multiplyScalar(1.1) }, uTail: { value: this.tail }, uFwd: { value: new THREE.Vector3(0, 0, -1) }, uUp: { value: new THREE.Vector3(0, 1, 0) },
      uBrake: { value: 0 }, uCarS: { value: 0 }, uHot: { value: 0 }, uGlow: { value: 1 }, uHero: { value: kind === 'HERO' ? 1 : 0 }, uFade: { value: 1 }, uPrevM: { value: new THREE.Matrix4() }, uWheel: { value: 0 },
    };
    this.mat = mat({ uniforms: this.u, vertexShader: VERT.replace('GPREV', g ? '' : 'gPrev=uPrevM*vec4(position,1.0);'), fragmentShader: g ? GHOST_FRAG : FRAG, defines: lite ? { LITE: 1 } : {}, ...(g ? ADD : { side: THREE.DoubleSide }) }); this.solid = [];
    const track = (m, wheel) => {   // per-draw uniforms: last frame's matrix for motion vectors, tyre / bodywork switch
      if (g) return m; const prev = new THREE.Matrix4(); m.userData.prev = prev; m.userData.fresh = true; MOVERS.push(m); this.solid.push(m);
      m.onBeforeRender = (r, s, c, geo, mt) => { if (mt !== this.mat) return; this.u.uPrevM.value.copy(prev); this.u.uWheel.value = wheel; mt.uniformsNeedUpdate = true; }; return m;
    };
    this.depthMat = depthMat; this.body.add(track(new THREE.Mesh(geos[kind], this.mat), 0));
    this.wheels = [[-0.86, -1.42, 1], [0.86, -1.42, 1], [-0.88, 1.42, 0], [0.88, 1.42, 0]].map(([x, z, f]) => { const p = new THREE.Group(), m = track(new THREE.Mesh(f ? wheelF : wheelR, this.mat), 1); p.position.set(x, f ? 0.36 : 0.39, z); p.add(m); this.root.add(p); return { p, m, f }; });
    if (!g) {
      this.fu = { uLen: { value: 1 }, uPow: { value: 0 }, uFl: { value: lin(o.flame || 0x30a0ff) } };
      const fm = mat({ uniforms: this.fu, vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, side: THREE.DoubleSide, ...ADD });
      this.flames = [-0.26, 0.26].map((x) => { const m = new THREE.Mesh(flameG, fm); m.position.set(x, 0.5, 2.2); m.renderOrder = 5; this.body.add(m); return m; });
    }
    this.root.traverse((m) => { m.frustumCulled = false; }); this.reset();
  }
  reset() { for (const m of this.solid) m.userData.fresh = true; this.spin = 0; this.roll = 0; this.pitch = 0; this.bob = 0; this.bobV = 0; this.pow = 0; this.brake = 0; this.pitchA = 0; if (this.fu) this.fu.uPow.value = 0; }
  thump(v) { this.bobV -= v; }
  // c: sim car (s, lat, y, slip, speed, ...)
  update(c, dt, ex = {}) {
    frame(c.s, F);
    const air = c.airborne, latV = c.latV || 0, acc = ex.accel || 0;
    const rollT = Math.max(-0.2, Math.min(0.2, latV * 0.006 + (c.drifting ? c.slip * 0.20 : c.slip * 0.10))), k = Math.min(1, dt * 9);
    this.roll += (rollT - this.roll) * k; this.pitch += (Math.max(-0.045, Math.min(0.05, acc * 0.0011)) - this.pitch) * k;
    const pa = air ? Math.max(-0.16, Math.min(0.2, (c.vy || 0) * 0.014)) : ex.ramp || 0; this.pitchA += (pa - this.pitchA) * Math.min(1, dt * 6);
    this.bobV += (-this.bob * 260 - this.bobV * 15) * Math.min(dt, 0.03); this.bob += this.bobV * Math.min(dt, 0.03); this.bob = Math.max(-0.17, Math.min(0.2, this.bob));
    const l = c.lat, y = c.y;
    this.root.position.set(F.px + F.rx * l + F.ux * y, F.py + F.ry * l + F.uy * y, F.pz + F.rz * l + F.uz * y);
    M.set(F.rx, F.ux, -F.fx, 0, F.ry, F.uy, -F.fy, 0, F.rz, F.uz, -F.fz, 0, 0, 0, 0, 1); qa.setFromRotationMatrix(M);
    eu.set(this.pitchA + (ex.tumbleP || 0), -c.slip - (ex.tumbleY || 0), ex.tumbleR || 0, 'YXZ'); qb.setFromEuler(eu); this.root.quaternion.copy(qa).multiply(qb);
    this.body.position.y = 0.02 + this.bob + Math.sin(ex.t * 37) * 0.006 * Math.min(1, c.speed / 50); this.body.rotation.set(this.pitch, 0, this.roll);
    this.spin -= (c.speed * dt) / 0.37; const st = ex.steer || 0;
    for (const w of this.wheels) { w.m.rotation.x = this.spin; if (w.f) w.p.rotation.y = -st * 0.3 + (c.drifting ? c.slip * 0.9 : 0); w.p.position.y = (w.f ? 0.36 : 0.39) - (air ? 0.1 : 0); }
    this.u.uFwd.value.set(F.fx, F.fy, F.fz); this.u.uUp.value.set(F.ux, F.uy, F.uz); this.u.uCarS.value = c.s;
    this.brake += ((c.braking ? 1 : 0) - this.brake) * Math.min(1, dt * 16); this.u.uBrake.value = this.brake;
    const pw = c.boosting ? 1 : 0; this.pow += (pw - this.pow) * Math.min(1, dt * (pw ? 14 : 7)); this.u.uHot.value = Math.max(this.pow, c.drifting ? 0.5 : 0);
    if (this.fu) { this.fu.uPow.value = this.pow * (0.85 + 0.15 * Math.sin(ex.t * 90)); this.fu.uLen.value = 0.5 + this.pow * 2.3 + 0.3 * Math.sin(ex.t * 61); for (const f of this.flames) f.visible = this.pow > 0.02; }
  }
  // world position of a local point on the body
  local(x, y, z, out) { return out.set(x, y, z).applyQuaternion(this.root.quaternion).add(this.root.position); }
}
