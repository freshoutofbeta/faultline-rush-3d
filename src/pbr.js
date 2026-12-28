// Physically based shading shared by every surface: Cook-Torrance GGX, split-sum image-based
// lighting from baked HDR panoramas, filtered moon shadows, and a procedural normal / roughness
// texture library. Nothing is downloaded: the HDRIs and maps are generated at boot.
import * as THREE from '../vendor/three.module.js';
import { COMMON, ENVS, U, mat, setPalette, tileNoise, fbm } from './shaders.js';
import { rng } from './trackdata.js';

export const CONCRETE = 0, STEEL = 1, ROCK = 2, PANEL = 3, CARBON = 4, FLAKE = 5;

export const PBR = /* glsl */`
#define PI 3.14159265
uniform samplerCube tEnvA, tEnvB; uniform float uEnvMix, uEnvLod, uEnvI, uShadowOn, uFrame;
uniform sampler2DArray tPBR; uniform sampler2D tShadow; uniform mat4 uShadowM; uniform vec3 uKeyDir, uKeyCol;
float ign(vec2 p){ p += 5.588238*mod(uFrame, 64.0); return fract(52.9829189*fract(dot(p, vec2(0.06711056,0.00583715)))); }
// prefiltered radiance for a GGX lobe; the last mip doubles as cosine-weighted irradiance
vec3 envL(vec3 d, float r){
  float l = uEnvLod*r*(2.0-r); vec3 c = textureLod(tEnvA, d, l).rgb;
  if (uEnvMix > 0.002) c = mix(c, textureLod(tEnvB, d, l).rgb, uEnvMix);
  return c*uEnvI;
}
// split-sum BRDF: x scales F0, y is the F90 bias (Karis' analytic fit)
vec2 dfg(float r, float nv){ vec4 k = r*vec4(-1.0,-0.0275,-0.572,0.022) + vec4(1.0,0.0425,1.04,-0.04); float a = min(k.x*k.x, exp2(-9.28*nv))*k.x + k.y; return vec2(-1.04,1.04)*a + k.zw; }
vec3 ggx(vec3 N, vec3 V, vec3 L, vec3 f0, float r){
  float a2 = max(r*r*r*r, 1e-4), nl = max(dot(N,L), 0.0), nv = max(dot(N,V), 1e-3); vec3 H = normalize(L+V); float nh = max(dot(N,H), 0.0), lh = max(dot(L,H), 0.0);
  float d = (nh*a2-nh)*nh+1.0, D = a2/(PI*d*d), G = 0.5/(nl*sqrt(nv*nv*(1.0-a2)+a2) + nv*sqrt(nl*nl*(1.0-a2)+a2) + 1e-5);
  return min(D*G, 48.0)*nl*(f0 + (1.0-f0)*pow(1.0-lh, 5.0));
}
// The HDRI already contains the moon disc, so polished surfaces reflect it from there; only broad lobes take the analytic light.
float keySpec(float r){ return smoothstep(0.22, 0.45, r); }
// widen the lobe where the normal varies inside a pixel, so highlights do not sparkle
float specAA(vec3 N, float r){ vec3 x = dFdx(N), y = dFdy(N); return clamp(pow(r*r*r*r + min(0.5*(dot(x,x)+dot(y,y)), 0.18), 0.25), 0.045, 1.0); }
float specOcc(float nv, float ao, float r){ return clamp(pow(nv+ao, exp2(-16.0*r-1.0)) - 1.0 + ao, 0.0, 1.0); }
vec4 surf(float layer, vec2 uv){ return texture(tPBR, vec3(uv, layer)); }
// world-space normal from a planar-projected map: floors use xz, walls use (along, up)
vec3 bend(vec3 N, vec2 nm, float k){ vec3 T = abs(N.y) > 0.6 ? vec3(1.0,0.0,0.0) : normalize(vec3(N.z,0.0,-N.x)); vec3 B = normalize(cross(N,T)); T = cross(B,N); return normalize(N + (T*nm.x + B*nm.y)*k); }
float moonShadow(vec3 wp, vec3 n){
  #ifdef LITE
  return 1.0;
  #else
  if (uShadowOn < 0.5) return 1.0;
  vec3 p = (uShadowM*vec4(wp + n*0.10, 1.0)).xyz; vec2 e = abs(p.xy-0.5); float m = max(e.x, e.y); if (m > 0.499 || p.z > 1.0 || p.z < 0.0) return 1.0;
  float a = ign(gl_FragCoord.xy)*6.2832, s = 0.0; vec2 px = 1.7/vec2(textureSize(tShadow, 0));
  for (int j=0; j<8; j++) { float q = sqrt((float(j)+0.5)/8.0), t = a + float(j)*2.39996; s += step(p.z-0.0006, textureLod(tShadow, p.xy + vec2(cos(t),sin(t))*q*px, 0.0).r); }
  return mix(s*0.125, 1.0, smoothstep(0.42, 0.499, m));
  #endif
}
// Full surface response. local = extra reflected radiance from nearby fixtures, dif = extra irradiance.
vec3 shade(vec3 alb, float metal, float r, vec3 N, vec3 Ng, vec3 V, vec3 wp, float ao, vec3 local, vec3 dif){
  r = specAA(N, r); vec3 f0 = mix(vec3(0.04), alb, metal), da = alb*(1.0-metal); float nv = clamp(dot(N,V), 0.02, 1.0);
  vec3 R = normalize(mix(reflect(-V,N), N, r*r*r*r)); vec2 ab = dfg(r, nv);
  gSpec = (envL(R, r) + local)*(f0*ab.x + ab.y)*specOcc(nv, ao, r); gRough = r; gNrm = N; gMask = 1.0;
  vec3 c = da*(envL(N, 1.0)*ao + dif) + gSpec; float nl = max(dot(N,uKeyDir), 0.0);
  if (nl > 0.0) { float sh = moonShadow(wp, Ng); c += (da/PI*nl + ggx(N, V, uKeyDir, f0, r)*keySpec(r))*uKeyCol*sh; }
  return c;
}
`;

// ---------- HDRI panoramas ----------
// Unclamped linear radiance: sky gradient, nebula, a moon far brighter than the haze, a lit skyline
// and the lava below. PMREM turns each into a GGX mip chain.
const ENV_RT = [];
export function bakeEnvironments(renderer) {
  const scene = new THREE.Scene(), sky = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), mat({
    side: THREE.BackSide, depthWrite: false, depthTest: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix*viewMatrix*vec4(position+cameraPosition,1.0); }',
    fragmentShader: COMMON + /* glsl */`
    varying vec3 vD;
    void main(){
      vec3 d = normalize(vD), c = skyCol(d); vec2 q = d.xz/(1.0+abs(d.y));
      float n = texture2D(tNoise, q*0.7).r, n2 = texture2D(tNoise, q*1.6).a;
      c += mix(uFogA,uFogB,n2)*smoothstep(0.45,0.95,n)*1.3*smoothstep(0.02,0.3,d.y);
      float m = length(d-uMoonDir)/0.155;
      c += mix(vec3(1.0,0.86,0.92)*1.9, vec3(6.0,4.6,3.2), uDay)*smoothstep(1.05,0.9,m) + (uFogA*1.6+vec3(0.16,0.05,0.07))*exp(-max(m-0.9,0.0)*2.1)*(1.0+uDay);
      // skyline: towers with warm / neon windows (city stages) or ridgelines (wild stages)
      float az = atan(d.x,-d.z)*9.0, id = floor(az), h = 0.05+0.26*h11(id+3.7)*h11(id*1.7+9.1);
      float ridge = 0.04 + 0.16*texture2D(tNoise, vec2(atan(d.x,-d.z)*0.16, 0.3)).r;
      if (uSkyline < 0.5 && d.y > -0.12 && d.y < ridge) {
        float snow = uIce*smoothstep(ridge-0.05, ridge-0.01, d.y);
        c = mix(c, mix(uRock*(0.6+0.8*uDay) + uChasm*0.08, vec3(1.4,1.5,1.7)*uDay, snow), 0.85);
      } else if (uSkyline > 0.5 && d.y > -0.12 && d.y < h) {
        vec2 g = vec2(fract(az)*7.0, d.y*70.0); float on = step(0.62, h21(floor(g)+id*13.0));
        vec3 wc = mix(vec3(1.0,0.62,0.30), mix(uNeonA,uNeonB,step(0.5,h11(id))), step(0.55,h21(vec2(floor(g.y),id))));
        c = mix(c, hazeCol(d)*0.45 + wc*on*0.85, 0.75);
      }
      // molten chasm
      float dn = smoothstep(-0.04,-0.55,d.y);
      if (dn > 0.0) { vec2 p = d.xz/max(-d.y,0.05)*0.35; float a = texture2D(tNoise,p).r; c = mix(c, vec3(0.03,0.012,0.012) + uChasm*(0.22 + 1.1*smoothstep(0.13,0.0,abs(a-0.5)) + 1.4*smoothstep(0.6,0.8,a)), dn); }
      gl_FragColor = vec4(c, 1.0);
    }` }));
  sky.frustumCulled = false; scene.add(sky);
  const gen = new THREE.PMREMGenerator(renderer);
  for (const rt of ENV_RT) rt.dispose();   // re-bake on stage change: release the previous stage's maps
  ENV_RT.length = 0;
  for (let i = 0; i < 3; i++) { setPalette(i); ENV_RT[i] = gen.fromScene(scene, 0, 0.1, 100); ENVS[i] = ENV_RT[i].texture; }
  U.uEnvLod.value = ENVS[0].mipmaps.length - 1;
  gen.dispose(); sky.geometry.dispose(); sky.material.dispose(); setPalette(0);
}

// ---------- tiling material library ----------
// One texture array, a layer per material: rg = tangent normal, b = roughness, a = albedo variation (0.5 = neutral).
export function buildMaterials(aniso, lite) {
  const S = lite ? 256 : 512, L = 6, rnd = rng(60211), out = new Uint8Array(S * S * 4 * L), M = S - 1, by = (v) => Math.max(0, Math.min(255, v * 255));
  const lo = fbm(S, 4, 5, rnd), md = fbm(S, 16, 4, rnd), hi = tileNoise(S, S / 2, rnd), sm = tileNoise(S, 48, rnd);
  const pack = (layer, k, f) => {     // f(x, y, i) -> [height, roughness, albedo]
    const h = new Float32Array(S * S), o = layer * S * S * 4; let i = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const v = f(x, y, i); h[i] = v[0]; out[o + i * 4 + 2] = by(v[1]); out[o + i * 4 + 3] = by(v[2]); }
    k *= S / 512; i = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
      const dx = (h[y * S + ((x + 1) & M)] - h[y * S + ((x - 1) & M)]) * k, dy = (h[((y + 1) & M) * S + x] - h[((y - 1) & M) * S + x]) * k, n = 0.5 / Math.hypot(dx, dy, 1);
      out[o + i * 4] = by(0.5 - dx * n); out[o + i * 4 + 1] = by(0.5 - dy * n);
    }
  };
  const groove = (x, n, w) => { const c = S / n, d = Math.min(x % c, c - (x % c)) / S; return d < w ? 1 - d / w : 0; };
  // cast concrete: soft undulation, air pockets, formwork seams
  pack(CONCRETE, 5, (x, y, i) => { const pore = Math.max(0, sm[i] - 0.80) * 4, g = groove(y, 2, 0.006); return [lo[i] * 0.9 + md[i] * 0.5 + hi[i] * 0.10 - pore * 0.5 - g * 0.35, 0.68 + (md[i] - 0.5) * 0.5 + pore * 0.2, 0.5 + (lo[i] - 0.5) * 0.7 + (hi[i] - 0.5) * 0.18 - pore * 0.2 - g * 0.2]; });
  // painted steel plate: seams, rivets, scuffed streaks
  pack(STEEL, 5, (x, y, i) => {
    const g = Math.max(groove(x, 2, 0.006), groove(y, 4, 0.006)), cx = S / 16, r = Math.hypot((x % cx) - cx / 2, ((y + S / 8 - S / 40) % (S / 4)) - cx / 2) / S, rv = r < 0.009 ? Math.sqrt(1 - (r / 0.009) ** 2) : 0;
    const wear = Math.max(0, lo[i] * 0.6 + md[i] * 0.4 - 0.52) * 4; return [md[i] * 0.12 + hi[i] * 0.04 - g * 0.8 + rv * 0.7, 0.36 + (md[i] - 0.5) * 0.45 + wear * 0.25 + g * 0.3, 0.5 + (lo[i] - 0.5) * 0.4 + wear * 0.12 - g * 0.3];
  });
  // fractured rock: ridged noise
  pack(ROCK, 9, (x, y, i) => { const a = 1 - Math.abs(lo[i] - 0.5) * 5, b = 1 - Math.abs(md[i] - 0.5) * 4; return [a * 0.8 + b * 0.5 + hi[i] * 0.12, 0.80 - a * 0.16 + (md[i] - 0.5) * 0.2, 0.42 + b * 0.16 + (hi[i] - 0.5) * 0.1]; });
  // facade cladding: panel grid with slightly dished sheets
  pack(PANEL, 6, (x, y, i) => { const g = Math.max(groove(x, 4, 0.004), groove(y, 4, 0.004)), id = tone(x, y, S / 4); return [lo[i] * 0.35 + hi[i] * 0.03 - g * 0.7, 0.34 + id * 0.18 + (md[i] - 0.5) * 0.25 + g * 0.3, 0.42 + id * 0.18 - g * 0.3]; });
  // 2x2 twill carbon fibre under satin lacquer
  pack(CARBON, 7, (x, y) => { const c = S / 32, u = Math.floor(x / c), v = Math.floor(y / c), w = ((u + v) & 3) < 2, t = ((w ? x : y) % c) / c; return [Math.sin(t * Math.PI) * 0.5, w ? 0.30 : 0.42, w ? 0.58 : 0.42]; });
  // metallic flake (rg) for car paint; b carries low-frequency orange peel
  { const o = FLAKE * S * S * 4; for (let i = 0; i < S * S; i++) { const a = rnd() * 6.2832, r = Math.sqrt(rnd()) * 0.5; out[o + i * 4] = by(0.5 + Math.cos(a) * r); out[o + i * 4 + 1] = by(0.5 + Math.sin(a) * r); out[o + i * 4 + 2] = by(sm[i]); out[o + i * 4 + 3] = by(rnd()); } }
  const t = new THREE.DataArrayTexture(out, S, S, L); t.format = THREE.RGBAFormat; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = Math.min(8, aniso); t.needsUpdate = true; U.tPBR.value = t;
}
const tone = (x, y, c) => { const n = Math.sin(Math.floor(x / c) * 12.9898 + Math.floor(y / c) * 78.233) * 43758.5453; return n - Math.floor(n); };

// ---------- moon shadow map ----------
const LAYER = 1;
export class MoonShadow {
  constructor(size, half = 62) {
    const depth = new THREE.DepthTexture(size, size, THREE.UnsignedIntType); depth.minFilter = depth.magFilter = THREE.NearestFilter;
    this.rt = new THREE.WebGLRenderTarget(size, size, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.size = size; this.half = half; this.cam = new THREE.OrthographicCamera(-half, half, half, -half, 1, 260); this.cam.layers.set(LAYER); this.casters = [];
    this.bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1); this.c = new THREE.Vector3(); this.inv = new THREE.Matrix4(); U.tShadow.value = depth;
  }
  add(mesh, depthMat) { mesh.layers.enable(LAYER); this.casters.push({ mesh, depthMat, mat: mesh.material }); }
  render(r, scene, x, y, z) {
    const cam = this.cam, d = U.uKeyDir.value, tx = (2 * this.half) / this.size;
    // snap to whole texels in light space so edges do not crawl as the car moves
    cam.position.set(0, 0, 0); cam.up.set(0, 1, 0); cam.lookAt(-d.x, -d.y, -d.z); cam.updateMatrixWorld(); this.inv.copy(cam.matrixWorld).invert();
    const c = this.c.set(x, y, z).applyMatrix4(this.inv); c.x = Math.round(c.x / tx) * tx; c.y = Math.round(c.y / tx) * tx; c.z += 130; cam.position.copy(c.applyMatrix4(cam.matrixWorld)); cam.updateMatrixWorld();
    for (const k of this.casters) k.mesh.material = k.depthMat;
    r.setRenderTarget(this.rt); r.clear(); r.render(scene, cam);
    for (const k of this.casters) k.mesh.material = k.mat;
    U.uShadowM.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).premultiply(this.bias); U.uShadowOn.value = 1;
  }
}
