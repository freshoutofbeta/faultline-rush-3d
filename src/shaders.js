// Shared uniforms, sector palettes, GLSL environment/fog library, the G-buffer material wrapper
// every surface goes through, and the asphalt / noise textures.
import * as THREE from '../vendor/three.module.js';
import { rng } from './trackdata.js';
import { STAGES } from './stages.js';

const V3 = (r, g, b) => new THREE.Vector3(r, g, b);
export const U = {
  uTime: { value: 0 }, uCS: { value: -999 }, uHeroS: { value: 0 },
  uFogA: { value: V3(0, 0, 0) }, uFogB: { value: V3(0, 0, 0) }, uSkyTop: { value: V3(0, 0, 0) },
  uChasm: { value: V3(0, 0, 0) }, uNeonA: { value: V3(0, 0, 0) }, uNeonB: { value: V3(0, 0, 0) },
  uFogD: { value: 0.0042 }, uBaseY: { value: 0 }, uCrackBase: { value: 0 },
  uMoonDir: { value: V3(0.25, 0.2, -1).normalize() },
  // per-stage look: daylight amount, road wetness, ice, skyline, road / rock / chasm-floor albedo
  uDay: { value: 0 }, uWet: { value: 1 }, uIce: { value: 0 }, uSkyline: { value: 1 },
  uRoadAlb: { value: V3(0.056, 0.057, 0.066) }, uRock: { value: V3(0.05, 0.04, 0.058) }, uRock2: { value: V3(0.125, 0.095, 0.12) }, uFloor: { value: V3(0.03, 0.012, 0.012) },
  tNoise: { value: null },
  // image-based lighting: GGX-prefiltered HDR panoramas, blended between neighbouring sectors
  tEnvA: { value: null }, tEnvB: { value: null }, uEnvMix: { value: 0 }, uEnvLod: { value: 5 }, uEnvI: { value: 1.25 },
  tPBR: { value: null },
  // moon key light and its shadow map
  uKeyDir: { value: V3(0.25, 0.6, -1).normalize() }, uKeyCol: { value: V3(1.75, 1.55, 2.35) },
  tShadow: { value: null }, uShadowM: { value: new THREE.Matrix4() }, uShadowOn: { value: 0 },
  // temporal inputs: last drawn frame's unjittered view-projection and clock, sub-pixel jitter in NDC
  uPrevVP: { value: new THREE.Matrix4() }, uPrevT: { value: 0 }, uJit: { value: new THREE.Vector2() }, uFrame: { value: 0 },
};
export const ENVS = [];      // one prefiltered HDRI per sector, filled by bakeEnvironments()
export const MOVERS = [];    // meshes that need last frame's model matrix for motion vectors
// Linear HDR palettes, one per sector, owned by the active stage (stages.js). The array is refilled in place.
export const PALETTES = STAGES[0].look.palettes.slice();
// Stage look: palettes, sun / key light, exposure and the material uniforms. Call before baking environments.
export function applyLook(look) {
  PALETTES.length = 0; PALETTES.push(...look.palettes);
  U.uMoonDir.value.fromArray(look.sun).normalize(); U.uKeyDir.value.fromArray(look.key).normalize(); U.uKeyCol.value.fromArray(look.keyCol);
  U.uDay.value = look.day; U.uWet.value = look.wet; U.uIce.value = look.ice; U.uSkyline.value = look.skyline; U.uEnvI.value = look.envI;
  U.uRoadAlb.value.fromArray(look.road); U.uRock.value.fromArray(look.rock); U.uRock2.value.fromArray(look.rock2); U.uFloor.value.fromArray(look.floor);
  setPalette(0);
}
const mixv = (v, a, b, t) => v.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
export function setPalette(x) {   // x: continuous sector coordinate 0..2
  const i = Math.min(1, Math.floor(x)), t = Math.min(1, Math.max(0, x - i)), a = PALETTES[i], b = PALETTES[i + 1];
  mixv(U.uFogA.value, a.fogA, b.fogA, t); mixv(U.uFogB.value, a.fogB, b.fogB, t); mixv(U.uSkyTop.value, a.sky, b.sky, t);
  mixv(U.uChasm.value, a.chasm, b.chasm, t); mixv(U.uNeonA.value, a.nA, b.nA, t); mixv(U.uNeonB.value, a.nB, b.nB, t);
  if (ENVS.length) { U.tEnvA.value = ENVS[i]; U.tEnvB.value = ENVS[i + 1]; U.uEnvMix.value = t; }
  U.uFogD.value = a.fog + (b.fog - a.fog) * t; U.uCrackBase.value = a.crack + (b.crack - a.crack) * t;
}

export const COMMON = /* glsl */`
uniform float uTime, uCS, uHeroS, uFogD, uBaseY, uCrackBase;
uniform vec3 uFogA, uFogB, uSkyTop, uChasm, uNeonA, uNeonB, uMoonDir, uRoadAlb, uRock, uRock2, uFloor;
uniform float uDay, uWet, uIce, uSkyline;
uniform sampler2D tNoise;
float h11(float n){ return fract(sin(n*12.9898)*43758.5453); }
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
// Horizon haze colour in a direction: fog and sky agree so geometry melts into the sky.
vec3 hazeCol(vec3 d){
  float a = 0.5 + 0.5*sin(atan(d.x, -d.z)*2.0 + 0.6);
  vec3 c = mix(uFogA, uFogB, a);
  c += uChasm*0.30*smoothstep(0.02, -0.42, d.y);
  // forward-scattered moonlight (Henyey-Greenstein, g = 0.72) so the haze brightens toward the light
  float mu = dot(d, uMoonDir); c += (uFogA*0.55 + vec3(0.030,0.024,0.034))*0.4816/pow(max(1.5184 - 1.44*mu, 1e-3), 1.5)*(0.16 + 0.12*uDay);
  return c;
}
vec3 skyCol(vec3 d){
  float h = max(d.y, 0.0);
  vec3 c = mix(uSkyTop, hazeCol(d), exp(-h*6.0));
  c += uFogA*0.35*exp(-abs(d.y-0.02)*18.0);
  return c;
}
vec3 applyFog(vec3 c, vec3 wp){
  vec3 v = wp - cameraPosition; float d = length(v); vec3 dir = v/max(d, 1e-3);
  float f = 1.0 - exp(-pow(d*uFogD, 1.45));
  // exponential height fog integrated analytically along the ray: thin overhead, dense in the chasm
  float k = 0.022, y0 = (cameraPosition.y-uBaseY)*k, dy = v.y*k, hd = exp(-clamp(y0, -4.0, 4.0))*(abs(dy) > 1e-3 ? (1.0-exp(-clamp(dy, -5.0, 5.0)))/clamp(dy, -5.0, 5.0) : 1.0);
  f = 1.0 - (1.0-f)*exp(-d*uFogD*0.16*clamp(hd, 0.0, 5.0));
  float low = smoothstep(uBaseY-6.0, uBaseY-85.0, wp.y);
  low *= 0.80 + 0.40*texture2D(tNoise, wp.xz*0.006 + uTime*0.012).a;       // drifting ground mist
  f = clamp(max(f, low*0.72*smoothstep(8.0, 60.0, d)), 0.0, 1.0); gFog = f;
  return mix(c, hazeCol(dir) + uChasm*low*0.22, f);
}
vec3 magma(float x){ return vec3(5.5,1.05,0.10)*x + vec3(3.0,2.4,1.1)*x*x*x; }
`;
// Collapse animation, evaluated on the GPU from one texel per entity:
// R = collapse start time, G = front offset, B = forced crack amount, A = trigger s
export const COLLAPSE_VERT = /* glsl */`
uniform highp sampler2D tEnt;
attribute float aEnt; attribute vec3 aPivot;
varying float vCrack; varying float vAge;
vec3 rotAx(vec3 v, vec3 k, float a){ float c=cos(a), s=sin(a); return v*c + cross(k,v)*s + k*dot(k,v)*(1.0-c); }
void collapseAt(inout vec3 pos, inout vec3 nrm, float kind, float T){
  int id = int(aEnt + 0.5);
  vec4 e = texelFetch(tEnt, ivec2(id % 128, id / 128), 0);
  float age = T - e.r, near = e.a - uCS;
  vCrack = clamp(max(max(smoothstep(46.0, 2.0, near), e.b), step(0.0, age)), 0.0, 1.0);
  vAge = age;
  if (age < 0.0 && kind < 0.5 && e.b < 0.01 && near > 16.0) return;   // healthy deck: no work
  float r1 = h11(aEnt+0.37), r2 = h11(aEnt*1.7+3.1), r3 = h11(aEnt*2.3+7.7);
  if (kind > 0.5) {                       // rubble: hidden until its slab lets go, then ejected
    if (age < 0.0 || age > 3.4) { pos = aPivot - vec3(0.0, 400.0, 0.0); return; }
    vec3 ax = normalize(vec3(r1-0.5, r2-0.5, r3-0.5)+0.01);
    vec3 l = rotAx(pos-aPivot, ax, age*(4.0+9.0*r1)); nrm = rotAx(nrm, ax, age*(4.0+9.0*r1));
    pos = aPivot + l + vec3((r1-0.5)*13.0, 5.0+15.0*r2, (r3-0.5)*13.0)*age - vec3(0.0, 13.0*age*age, 0.0);
    return;
  }
  // pre-collapse tremor
  float tr = e.b*0.5 + smoothstep(16.0, 0.0, near);
  if (age < 0.0) { pos.y += tr*0.045*sin(T*(46.0+20.0*r1) + aEnt*3.0); return; }
  if (age > 4.2) { pos = aPivot - vec3(0.0, 400.0, 0.0); return; }
  vec3 ax = normalize(vec3(cos(r1*6.283), 0.12*(r3-0.5), sin(r1*6.283)));
  float hold = 0.10 + 0.32*r2, a2 = max(0.0, age-hold);
  float ang = (0.10*smoothstep(0.0, hold, age) + a2*(0.35+0.75*r3) + a2*a2*0.32)*(r2>0.5?1.0:-1.0);
  pos = aPivot + rotAx(pos-aPivot, ax, ang); nrm = rotAx(nrm, ax, ang);
  pos.y -= 0.35*smoothstep(0.0, hold, age) + 11.5*a2*a2;
  pos.xz += (vec2(r1, r3)-0.5)*3.5*a2;
}
// Current pose, plus the pose one drawn frame ago for motion vectors (skipped while a piece is at rest).
void collapse(inout vec3 pos, inout vec3 nrm, float kind){
  vec3 rest = pos, p0 = pos, n0 = nrm; collapseAt(pos, nrm, kind, uTime);
  if (pos != rest) collapseAt(p0, n0, kind, uPrevT);
  gPrev = vec4(p0, 1.0);
}
`;

// ---------- G-buffer wrapper ----------
// Every scene material is compiled through mat(). It writes three targets in one pass:
//   0  HDR radiance, a = how much ambient occlusion may darken this pixel (0 for light sources)
//   1  screen velocity (uv units), octahedral world normal
//   2  indirect specular already contained in 0 (screen-space reflections swap it out), roughness
// Additive effects write zero to 1 and 2, which leaves the surface behind them untouched.
const V_PRE = 'uniform mat4 uPrevVP; uniform float uPrevT; out highp vec4 vCurC, vPrevC; vec4 gPrev = vec4(0.0); float gFog = 0.0;\n#define main userMain\n';
const V_POST = '\n#undef main\nvoid main(){ userMain(); vCurC = gl_Position; vPrevC = uPrevVP*gPrev; }';
const F_OUT = 'layout(location=0) out highp vec4 oCol; layout(location=1) out highp vec4 oGeo; layout(location=2) out highp vec4 oSpec;\n#define gl_FragColor oCol\n#define main userMain\n';
const F_PRE = F_OUT + /* glsl */`in highp vec4 vCurC, vPrevC; uniform vec2 uJit;
vec3 gSpec = vec3(0.0), gNrm = vec3(0.0,1.0,0.0); float gRough = 1.0, gMask = 0.0, gFog = 0.0;
`;
const F_POST = /* glsl */`
#undef main
vec2 octEnc(vec3 n){ n /= abs(n.x)+abs(n.y)+abs(n.z); return n.z >= 0.0 ? n.xy : (1.0-abs(n.yx))*vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0); }
void main(){
  userMain();
  vec2 v = vPrevC.w > 0.01 ? ((vCurC.xy/vCurC.w - uJit) - vPrevC.xy/vPrevC.w)*0.5 : vec2(0.0);
  oCol = vec4(clamp(oCol.rgb, 0.0, 64.0), gMask*(1.0-gFog));
  oGeo = vec4(clamp(v, -1.0, 1.0), octEnc(gNrm)); oSpec = vec4(gSpec*(1.0-gFog), gRough);
}`;
const F_ADD_PRE = F_OUT + 'float gFog = 0.0;\n', F_ADD_POST = '\n#undef main\nvoid main(){ userMain(); oCol = vec4(clamp(oCol.rgb, 0.0, 64.0), 0.0); oGeo = vec4(0.0); oSpec = vec4(0.0); }';
export function mat(opts) {
  const add = opts.blending === THREE.CustomBlending;
  return new THREE.ShaderMaterial({ ...opts, glslVersion: THREE.GLSL3,
    vertexShader: (add ? 'float gFog = 0.0;\n' : V_PRE) + opts.vertexShader + (add ? '' : V_POST),
    fragmentShader: (add ? F_ADD_PRE : F_PRE) + opts.fragmentShader + (add ? F_ADD_POST : F_POST),
    uniforms: { ...U, ...(opts.uniforms || {}) } });
}
export const ADD = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor };

// ---------- procedural textures ----------
export function tileNoise(size, cells, rnd) {       // tileable value noise
  const g = new Float32Array(cells * cells); for (let i = 0; i < g.length; i++) g[i] = rnd();
  const out = new Float32Array(size * size), st = cells / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const fx = x * st, fy = y * st, x0 = fx | 0, y0 = fy | 0; let u = fx - x0, v = fy - y0; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
    const x1 = (x0 + 1) % cells, y1 = (y0 + 1) % cells;
    out[y * size + x] = (g[y0 * cells + x0] * (1 - u) + g[y0 * cells + x1] * u) * (1 - v) + (g[y1 * cells + x0] * (1 - u) + g[y1 * cells + x1] * u) * v;
  }
  return out;
}
export function fbm(size, base, oct, rnd) {
  const out = new Float32Array(size * size); let amp = 0.5, c = base, tot = 0;
  for (let o = 0; o < oct; o++) { const n = tileNoise(size, c, rnd); for (let i = 0; i < out.length; i++) out[i] += n[i] * amp; tot += amp; amp *= 0.5; c *= 2; }
  for (let i = 0; i < out.length; i++) out[i] /= tot;
  return out;
}
function dataTex(data, size, aniso) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = aniso; t.needsUpdate = true; return t;
}
export function buildTextures(aniso) {
  const rnd = rng(9173), S = 256;
  // tNoise: four independent fbm channels
  const n = [fbm(S, 4, 5, rnd), fbm(S, 8, 4, rnd), fbm(S, 16, 3, rnd), fbm(S, 5, 5, rnd)], nd = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) for (let c = 0; c < 4; c++) nd[i * 4 + c] = Math.max(0, Math.min(255, (n[c][i] - 0.5) * 340 + 128));
  U.tNoise.value = dataTex(nd, S, 4);
  // asphalt height -> normal.xy, roughness, albedo aggregate
  const R = 512, coarse = fbm(R, 8, 4, rnd), fine = tileNoise(R, 256, rnd), mid = tileNoise(R, 96, rnd), h = new Float32Array(R * R);
  for (let i = 0; i < h.length; i++) h[i] = coarse[i] * 1.5 + fine[i] * 0.55 + mid[i] * 0.5;
  // tar seams / hairline cracks scratched into the height field
  for (let k = 0; k < 9; k++) {
    let x = rnd() * R, y = rnd() * R, a = rnd() * 6.28;
    for (let j = 0; j < 330; j++) { a += (rnd() - 0.5) * 0.7; x += Math.cos(a); y += Math.sin(a); const q = ((y + R * 4) & (R - 1)) * R + ((x + R * 4) & (R - 1)); h[q] -= 0.7; h[(q + 1) % h.length] -= 0.3; }
  }
  const rd = new Uint8Array(R * R * 4);
  for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
    const i = y * R + x, dx = h[y * R + ((x + 1) & (R - 1))] - h[y * R + ((x - 1) & (R - 1))], dy = h[((y + 1) & (R - 1)) * R + x] - h[((y - 1) & (R - 1)) * R + x];
    rd[i * 4] = Math.max(0, Math.min(255, 128 - dx * 95)); rd[i * 4 + 1] = Math.max(0, Math.min(255, 128 - dy * 95));
    rd[i * 4 + 2] = Math.max(0, Math.min(255, 70 + coarse[i] * 130 + fine[i] * 50));
    rd[i * 4 + 3] = Math.max(0, Math.min(255, 60 + (h[i] - 1.2) * 130));
  }
  return { road: dataTex(rd, R, aniso) };
}
