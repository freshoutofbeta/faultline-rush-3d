// Deferred post pipeline. One G-buffer pass (see mat() in shaders.js), then:
//   GTAO + contact shadows (1/2 res) -> SSR (1/2 res) -> resolve + moon shafts -> TAA
//   -> tile-based velocity motion blur -> bloom pyramid -> eye adaptation -> grade.
// Lite mode (software GL, ?q=low) keeps bloom + grade and skips everything screen-space.
import * as THREE from '../vendor/three.module.js';
import { ADD, MOVERS, U } from './shaders.js';

const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const val = (o) => { const u = {}; for (const k in o) u[k] = { value: o[k] }; return u; };
const pass = (fs, u, extra) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: 'varying vec2 vUv;\n' + fs, uniforms: u, depthTest: false, depthWrite: false, ...extra });
const V2 = () => new THREE.Vector2();

// ACES filmic (Hill's RRT + ODT fit) and the exact sRGB transfer curve, shared with the rear-view mirror.
const TONE = /* glsl */`
vec3 aces(vec3 c){
  c = mat3(0.59719,0.07600,0.02840, 0.35458,0.90834,0.13383, 0.04823,0.01566,0.83777)*c;
  c = (c*(c+0.0245786)-0.000090537)/(c*(0.983729*c+0.4329510)+0.238081);
  return clamp(mat3(1.60475,-0.10208,-0.00327, -0.53108,1.10813,-0.07276, -0.07367,-0.00605,1.07602)*c, 0.0, 1.0);
}
vec3 srgb(vec3 c){ return mix(c*12.92, 1.055*pow(max(c,vec3(1e-5)), vec3(1.0/2.4))-0.055, step(0.0031308, c)); }
`;
const LIB = /* glsl */`
uniform sampler2D tC, tG, tS, tD; uniform mat4 uP, uIP, uV; uniform float uFrame;
float ign(vec2 p){ p += 5.588238*mod(uFrame, 64.0); return fract(52.9829189*fract(dot(p, vec2(0.06711056,0.00583715)))); }
vec3 vpos(vec2 u, float d){ vec4 p = uIP*vec4(vec3(u,d)*2.0-1.0, 1.0); return p.xyz/p.w; }
vec3 at(vec2 u){ return vpos(u, textureLod(tD, u, 0.0).r); }
vec3 octDec(vec2 e){ vec3 n = vec3(e, 1.0-abs(e.x)-abs(e.y)); float t = max(-n.z, 0.0); n.xy += vec2(n.x >= 0.0 ? -t : t, n.y >= 0.0 ? -t : t); return normalize(n); }
vec3 vnrm(vec2 u){ return normalize(mat3(uV)*octDec(textureLod(tG, u, 0.0).zw)); }
float luma(vec3 c){ return dot(c, vec3(0.2126,0.7152,0.0722)); }
`;

export class PostFX {
  constructor(renderer, lite) {
    this.r = renderer; this.lite = lite; this.tier = lite ? 0 : 2; const HF = THREE.HalfFloatType;
    this.scene = new THREE.Scene(); this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false; this.scene.add(this.quad);
    const mk = (o) => new THREE.WebGLRenderTarget(4, 4, { type: HF, depthBuffer: false, ...o });
    this.all = []; const sized = (div, o) => { const t = mk(o); this.all.push([t, div]); return t; };
    this.rt = sized(1, lite ? { depthBuffer: true } : { count: 3, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType) });
    if (!lite) { this.rt.textures[0].minFilter = this.rt.textures[0].magFilter = THREE.LinearFilter; this.rt.depthTexture.minFilter = this.rt.depthTexture.magFilter = THREE.NearestFilter; }
    this.levels = lite ? 4 : 6; this.bl = Array.from({ length: this.levels }, (_, i) => sized(2 << i));
    if (!lite) {
      this.ao = [sized(2), sized(2)]; this.ss = [sized(2), sized(2)]; this.shaft = sized(4);
      this.lit = sized(1); this.hist = [sized(1), sized(1)]; this.mb = sized(1); this.tile = [sized(16, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), sized(16, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })];
      this.exp = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: HF, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }));
    }
    this.mirror = new THREE.WebGLRenderTarget(384, 112, { type: HF, depthBuffer: true });
    this.vp = new THREE.Matrix4(); this.pos = new THREE.Vector3(1e9, 0, 0); this.tmp = new THREE.Vector4(); this.flip = 0; this.cut = true; this.n = 0;
    if (!lite) this.buildScreenSpace();
    this.buildFinal();
  }

  buildScreenSpace() {
    const g = this.g = val({ tC: this.rt.textures[0], tG: this.rt.textures[1], tS: this.rt.textures[2], tD: this.rt.depthTexture, uP: new THREE.Matrix4(), uIP: new THREE.Matrix4(), uV: new THREE.Matrix4(), uFrame: 0, uRes: V2(), uKey: new THREE.Vector3() });
    // --- ground-truth AO (2 slices, cosine-weighted arcs) + short ray march toward the moon
    this.mAO = pass(LIB + /* glsl */`uniform vec2 uRes; uniform vec3 uKey;
      void main(){
        float d = textureLod(tD, vUv, 0.0).r; if (d >= 1.0) { gl_FragColor = vec4(1.0,1.0,2000.0,1.0); return; }
        vec3 P = vpos(vUv, d), V = normalize(-P), N = vnrm(vUv); float z = -P.z, nz = ign(gl_FragCoord.xy), nz2 = fract(nz*7.13+0.37);
        float R = 1.7, px = clamp(R*uP[1][1]*0.5*uRes.y/z, 0.0, 90.0), vis = 0.0; P += N*0.004*z;
        if (px < 2.0) vis = 1.0; else {
          for (int s=0; s<2; s++) {
            float ph = (float(s)+nz)*1.5708; vec2 w = vec2(cos(ph), sin(ph)); vec3 dv = vec3(w,0.0), od = dv - dot(dv,V)*V, ax = normalize(cross(od,V)), pn = N - ax*dot(N,ax);
            float pl = max(length(pn),1e-4), n = (dot(od,pn) < 0.0 ? -1.0 : 1.0)*acos(clamp(dot(pn,V)/pl, -1.0, 1.0)); vec2 hz = vec2(-1.0);
            for (int j=0; j<5; j++) { float q = (float(j)+nz2)/5.0; vec2 o = w*(q*q*px+1.5)/uRes;
              vec3 a = at(vUv+o)-P, b = at(vUv-o)-P; float la = length(a), lb = length(b);
              hz.x = max(hz.x, mix(-1.0, dot(a,V)/la, clamp(1.0-la*la/(R*R),0.0,1.0))); hz.y = max(hz.y, mix(-1.0, dot(b,V)/lb, clamp(1.0-lb*lb/(R*R),0.0,1.0))); }
            float h1 = n + min(acos(hz.x)-n, 1.5708), h2 = n + max(-acos(hz.y)-n, -1.5708), cn = cos(n), sn = sin(n);
            vis += pl*0.25*((cn + 2.0*h1*sn - cos(2.0*h1-n)) + (cn + 2.0*h2*sn - cos(2.0*h2-n)));
          }
          vis = clamp(vis*0.5, 0.0, 1.0);
        }
        // contact shadow: catches the last centimetres the shadow map cannot resolve
        float sh = 1.0; if (z < 45.0 && dot(N,uKey) > 0.0) { float len = 0.35+0.02*z; for (int j=0; j<10; j++) { vec3 q = P + uKey*len*(float(j)+nz)/10.0; vec4 c = uP*vec4(q,1.0); vec2 u = c.xy/c.w*0.5+0.5; if (u.x<0.0||u.x>1.0||u.y<0.0||u.y>1.0) break; float dz = -q.z + at(u).z; if (dz > 0.015+0.001*z && dz < 0.5) { sh = float(j)/14.0; break; } } sh = mix(sh, 1.0, smoothstep(25.0,45.0,z)); }
        gl_FragColor = vec4(mix(vis, 1.0, smoothstep(90.0,160.0,z)), sh, z, 1.0);
      }`, g);
    // --- depth-aware blur shared by AO
    this.mAOB = pass(/* glsl */`uniform sampler2D t; uniform vec2 px;
      void main(){ vec4 c = texture2D(t, vUv); vec2 s = c.rg; float w = 1.0; for (int y=-2; y<=1; y++) for (int x=-2; x<=1; x++) { vec4 q = texture2D(t, vUv+(vec2(x,y)+0.5)*px); float k = exp(-abs(q.b-c.b)/(0.03*c.b+0.02)); s += q.rg*k; w += k; } gl_FragColor = vec4(s/w, c.b, 1.0); }`, val({ t: null, px: V2() }));
    // --- screen-space reflections: view-space march with binary refinement, weighted by confidence
    this.mSSR = pass(LIB + /* glsl */`
      void main(){
        vec4 sp = textureLod(tS, vUv, 0.0); float d = textureLod(tD, vUv, 0.0).r; gl_FragColor = vec4(0.0);
        if (d >= 1.0 || sp.a > 0.5 || dot(sp.rgb, vec3(1.0)) < 1e-4) return;
        vec3 P = vpos(vUv, d), N = vnrm(vUv), I = normalize(P); float z = -P.z; if (z > 220.0) return;
        float n1 = ign(gl_FragCoord.xy), n2 = fract(n1*13.7+0.21); vec3 R = normalize(reflect(I, N) + (vec3(n1, n2, fract(n1+n2))-0.5)*sp.a*sp.a*0.6);
        if (R.z > 0.55) return; P += N*(0.02+0.003*z);
        float t = 0.0, st = 0.10+0.012*z; st *= 0.6+0.8*n1; vec2 hit = vec2(-1.0); float pt = 0.0;
        for (int i=0; i<30; i++) {
          pt = t; t += st; st *= 1.19; vec3 q = P + R*t; if (q.z > -0.3) break; vec4 c = uP*vec4(q,1.0); vec2 u = c.xy/c.w*0.5+0.5; if (u.x<0.0||u.x>1.0||u.y<0.0||u.y>1.0) break;
          float sd = textureLod(tD, u, 0.0).r, dz = -q.z + vpos(u, sd).z;
          if (dz > 0.0 && dz < 0.35+(t-pt)*1.3 && sd < 1.0) {
            float a = pt, b = t; for (int k=0; k<5; k++) { float m = (a+b)*0.5; vec3 e = P+R*m; vec4 f = uP*vec4(e,1.0); u = f.xy/f.w*0.5+0.5; if (-e.z + at(u).z > 0.0) b = m; else a = m; }
            hit = u; t = b; break;
          }
        }
        if (hit.x < 0.0) return;
        vec2 e = smoothstep(vec2(0.0), vec2(0.10), hit)*smoothstep(vec2(1.0), vec2(0.90), hit);
        float k = e.x*e.y*smoothstep(0.5,0.32,sp.a)*smoothstep(0.55,0.25,R.z)*smoothstep(220.0,120.0,z);
        gl_FragColor = vec4(min(textureLod(tC, hit, 0.0).rgb, vec3(10.0))*k, k);
      }`, g);
    // roughness-scaled resolve; stretched vertically the way wet asphalt smears lights
    this.mSSB = pass(/* glsl */`uniform sampler2D t, tS, tA; uniform vec2 px;
      void main(){ float r = textureLod(tS, vUv, 0.0).a, z = texture2D(tA, vUv).b; vec4 s = texture2D(t, vUv)*1.5; float w = 1.5; vec2 o = px*vec2(1.0,1.8)*(0.6+7.0*r);
        for (int i=0; i<8; i++) { float a = float(i)*2.39996, q = sqrt((float(i)+0.7)/8.0); vec2 u = vUv+vec2(cos(a),sin(a))*q*2.0*o; float k = exp(-abs(texture2D(tA,u).b-z)/(0.10*z+0.05)); s += texture2D(t,u)*k; w += k; } gl_FragColor = s/w; }`, val({ t: null, tS: this.rt.textures[2], tA: null, px: V2() }));
    // --- moonlight shafts: radial scatter of unoccluded sky around the moon
    this.mSh = pass(LIB + /* glsl */`uniform vec3 uMoon;
      void main(){ vec3 s = vec3(0.0); if (uMoon.z > 0.0) { vec2 dl = (uMoon.xy-vUv)*0.75/20.0, u = vUv + dl*ign(gl_FragCoord.xy); float w = 1.0; for (int i=0; i<20; i++) { if (textureLod(tD,u,0.0).r >= 1.0) s += min(textureLod(tC,u,0.0).rgb, vec3(1.1))*w*smoothstep(0.34,0.03,length((u-uMoon.xy)*vec2(1.6,1.0))); w *= 0.94; u += dl; } s *= uMoon.z/20.0; } gl_FragColor = vec4(s, 1.0); }`, { ...g, uMoon: { value: new THREE.Vector3() } });
    // --- lighting resolve: AO on lit surfaces only, SSR replaces (never adds to) the baked specular
    this.mLit = pass(LIB + /* glsl */`uniform sampler2D tA, tR, tH; uniform vec2 uRes; uniform float uAO, uSSR;
      void main(){
        vec4 c0 = textureLod(tC, vUv, 0.0); vec3 c = c0.rgb; float d = textureLod(tD, vUv, 0.0).r;
        if (d < 1.0) {
          vec4 sp = textureLod(tS, vUv, 0.0); vec3 P = vpos(vUv, d); float z = -P.z;
          vec2 h = uRes*0.5, b = floor(vUv*h-0.5), f = fract(vUv*h-0.5); vec2 a = vec2(0.0); vec4 r = vec4(0.0); float w = 1e-4;
          for (int i=0; i<4; i++) { vec2 o = vec2(i&1, i>>1), u = (b+o+0.5)/h; vec4 q = textureLod(tA,u,0.0); float k = mix(1.0-f.x,f.x,o.x)*mix(1.0-f.y,f.y,o.y)*exp(-abs(q.b-z)/(0.04*z+0.03))+1e-4; a += q.rg*k; r += textureLod(tR,u,0.0)*k; w += k; }
          a /= w; r /= w;
          float lit = c0.a*(1.0-smoothstep(0.9,2.6,luma(c))), ao = mix(1.0, a.r, lit*uAO);
          vec3 base = max(c-sp.rgb, 0.0)*ao*mix(1.0, a.g, 0.45*lit*uAO), spec = sp.rgb*ao;
          if (uSSR > 0.5 && r.a > 0.002) { float nv = clamp(dot(vnrm(vUv), normalize(-P)), 0.02, 1.0); vec4 k = sp.a*vec4(-1.0,-0.0275,-0.572,0.022)+vec4(1.0,0.0425,1.04,-0.04); float q = min(k.x*k.x, exp2(-9.28*nv))*k.x+k.y; vec2 ab = vec2(-1.04,1.04)*q+k.zw; spec = spec*(1.0-r.a) + r.rgb*(0.04*ab.x+ab.y)*c0.a; }
          c = base+spec;
        }
        c += texture2D(tH, vUv).rgb*0.30; gl_FragColor = vec4(c, 1.0);
      }`, { ...g, ...val({ tA: null, tR: null, tH: null, uAO: 1, uSSR: 1 }) });
    // --- temporal AA: closest-depth velocity, Catmull-Rom history, YCoCg variance clip; FXAA where history fails
    this.mTAA = pass(/* glsl */`uniform sampler2D t, tHi, tG, tD; uniform vec2 px; uniform float uCut;
      vec3 yc(vec3 c){ return vec3(dot(c,vec3(0.25,0.5,0.25)), dot(c,vec3(0.5,0.0,-0.5)), dot(c,vec3(-0.25,0.5,-0.25))); } vec3 rg(vec3 c){ float a = c.x-c.z; return vec3(a+c.y, c.x+c.z, a-c.y); }
      vec3 tm(vec3 c){ return c/(1.0+max(c.r,max(c.g,c.b))); } vec3 itm(vec3 c){ return c/max(1.0-max(c.r,max(c.g,c.b)), 1e-3); }
      vec3 S(vec2 u){ return tm(textureLod(t,u,0.0).rgb); } float L(vec3 c){ return sqrt(dot(c, vec3(0.299,0.587,0.114))); }
      vec3 hist(vec2 u){ vec2 sz = 1.0/px, p = u*sz, c = floor(p-0.5)+0.5, f = p-c, w0 = f*(-0.5+f*(1.0-0.5*f)), w1 = 1.0+f*f*(-2.5+1.5*f), w2 = f*(0.5+f*(2.0-1.5*f)), w3 = f*f*(-0.5+0.5*f), w = w1+w2; vec2 a = (c-1.0)*px, b = (c+w2/w)*px, d = (c+2.0)*px;
        vec4 s = vec4(textureLod(tHi,vec2(b.x,a.y),0.0).rgb,1.0)*w.x*w0.y + vec4(textureLod(tHi,vec2(a.x,b.y),0.0).rgb,1.0)*w0.x*w.y + vec4(textureLod(tHi,b,0.0).rgb,1.0)*w.x*w.y + vec4(textureLod(tHi,vec2(d.x,b.y),0.0).rgb,1.0)*w3.x*w.y + vec4(textureLod(tHi,vec2(b.x,d.y),0.0).rgb,1.0)*w.x*w3.y; return tm(max(s.rgb/s.a, 0.0)); }
      vec3 fxaa(vec3 M){ float a = L(S(vUv-px)), b = L(S(vUv+vec2(px.x,-px.y))), c = L(S(vUv+vec2(-px.x,px.y))), d = L(S(vUv+px)), m = L(M), lo = min(m,min(min(a,b),min(c,d))), hi = max(m,max(max(a,b),max(c,d))); if (hi-lo < max(0.04, hi*0.125)) return M;
        vec2 g = vec2(-((a+b)-(c+d)), (a+c)-(b+d)); g = clamp(g/(min(abs(g.x),abs(g.y))+max((a+b+c+d)*0.03,0.008)), -8.0, 8.0)*px; vec3 A = 0.5*(S(vUv-g/6.0)+S(vUv+g/6.0)), B = A*0.5+0.25*(S(vUv-g*0.5)+S(vUv+g*0.5)); float l = L(B); return (l<lo||l>hi) ? A : B; }
      void main(){
        vec3 c = S(vUv); float bd = 2.0; vec2 bo = vec2(0.0); vec3 m1 = vec3(0.0), m2 = vec3(0.0);
        for (int y=-1; y<=1; y++) for (int x=-1; x<=1; x++) { vec2 o = vec2(x,y)*px; vec3 q = yc(S(vUv+o)); m1 += q; m2 += q*q; float d = textureLod(tD,vUv+o,0.0).r; if (d < bd) { bd = d; bo = o; } }
        vec2 v = textureLod(tG, vUv+bo, 0.0).xy, u = vUv-v;
        if (uCut > 0.5 || u.x<0.0 || u.y<0.0 || u.x>1.0 || u.y>1.0) { gl_FragColor = vec4(itm(fxaa(c)), 1.0); return; }
        m1 /= 9.0; vec3 sg = sqrt(max(m2/9.0-m1*m1, 0.0)), h = yc(hist(u)), e = sg*1.15+1e-4, dl = h-m1; vec3 k3 = abs(dl/e); float k = max(k3.x,max(k3.y,k3.z)); if (k > 1.0) h = m1+dl/k;
        float sp = length(v/px), a = clamp(0.09+0.006*sp+0.05*smoothstep(1.0,6.0,k), 0.09, 0.30);
        vec3 cur = k > 2.5 ? fxaa(c) : c; gl_FragColor = vec4(itm(clamp(mix(rg(h), cur, a), 0.0, 0.999)), 1.0);
      }`, val({ t: null, tHi: null, tG: this.rt.textures[1], tD: this.rt.depthTexture, px: V2(), uCut: 1 }));
    // --- motion blur: dominant velocity per 16 px tile, dilated, then a depth-aware gather
    this.mTile = pass(/* glsl */`uniform sampler2D t; uniform vec2 px; uniform float uSh, uMax, uAsp; void main(){ vec2 b = vec2(0.0); float m = 0.0; for (int y=0; y<4; y++) for (int x=0; x<4; x++) { vec2 v = textureLod(t, vUv+(vec2(x,y)-1.5)*4.0*px, 0.0).xy*uSh; float l = dot(v,v); if (l > m) { m = l; b = v; } } float l = length(b*vec2(uAsp,1.0)); gl_FragColor = vec4(b*min(1.0, uMax/max(l,1e-6)), 0.0, 1.0); }`, val({ t: this.rt.textures[1], px: V2(), uSh: 0, uMax: 0.014, uAsp: 1 }));
    this.mNb = pass(/* glsl */`uniform sampler2D t; uniform vec2 px; void main(){ vec2 b = vec2(0.0); float m = 0.0; for (int y=-1; y<=1; y++) for (int x=-1; x<=1; x++) { vec2 v = textureLod(t, vUv+vec2(x,y)*px, 0.0).xy; float l = dot(v,v); if (l > m) { m = l; b = v; } } gl_FragColor = vec4(b, 0.0, 1.0); }`, val({ t: null, px: V2() }));
    this.mMB = pass(LIB + /* glsl */`uniform sampler2D t, tT; uniform float uSh, uMax, uAsp; uniform vec2 uRes, uTile;
      float Z(vec2 u){ return -at(u).z; } float soft(float a, float b){ return clamp(1.0-(a-b)/(0.08*min(a,b)+0.05), 0.0, 1.0); }
      void main(){
        vec3 c = textureLod(t, vUv, 0.0).rgb; float n = ign(gl_FragCoord.xy); vec2 A = vec2(uAsp,1.0);
        vec2 vm = textureLod(tT, vUv+(vec2(n, fract(n*7.3))-0.5)*0.5*uTile, 0.0).xy; float lm = length(vm*A);
        if (lm*uRes.y < 0.75) { gl_FragColor = vec4(c, 1.0); return; }
        float z0 = Z(vUv), v0 = min(length(textureLod(tG,vUv,0.0).xy*A)*uSh, uMax), w = 1.0/clamp(v0*uRes.y*0.5, 1.0, 12.0); vec3 s = c*w;
        for (int i=0; i<11; i++) { float k = mix(-0.5, 0.5, (float(i)+n)/11.0); vec2 u = vUv+vm*k; float ds = abs(k)*lm, z = Z(u), v = min(length(textureLod(tG,u,0.0).xy*A)*uSh, uMax)*0.5, vh = v0*0.5;
          float q = soft(z,z0)*clamp(1.0-ds/max(v,1e-5),0.0,1.0) + soft(z0,z)*clamp(1.0-ds/max(vh,1e-5),0.0,1.0) + 2.0*(1.0-smoothstep(0.95*v,1.05*v+1e-5,ds))*(1.0-smoothstep(0.95*vh,1.05*vh+1e-5,ds));
          s += textureLod(t,u,0.0).rgb*q; w += q; }
        gl_FragColor = vec4(s/w, 1.0);
      }`, { ...g, ...val({ t: null, tT: null, uMax: 0.014, uAsp: 1, uTile: V2() }), uSh: this.mTile.uniforms.uSh });
    // --- eye adaptation: log-average luminance of a small bloom mip, eased over time
    this.mExp = pass(/* glsl */`uniform sampler2D t, tP; uniform float uK; void main(){ float s = 0.0; for (int y=0; y<4; y++) for (int x=0; x<6; x++) { vec3 c = textureLod(t, (vec2(x,y)+0.5)/vec2(6.0,4.0), 0.0).rgb; s += log(max(dot(c,vec3(0.2126,0.7152,0.0722)), 1e-3)); } float e = clamp(pow(0.115/exp(s/24.0), 0.45), 0.78, 1.32); gl_FragColor = vec4(mix(textureLod(tP, vec2(0.5), 0.0).r, e, uK), 0.0, 0.0, 1.0); }`, val({ t: null, tP: null, uK: 1 }));
  }

  buildFinal() {
    // --- bloom: 13-tap downsample with a Karis-weighted first level, tent upsample
    this.mDn = pass(/* glsl */`uniform sampler2D t; uniform vec2 px; uniform float uFirst;
      vec3 S(float x, float y){ return texture2D(t, vUv+vec2(x,y)*px).rgb; } vec4 K(vec3 c){ float m = max(c.r,max(c.g,c.b)); if (uFirst > 0.5) { c = min(c, vec3(20.0)); float s = clamp(m-0.55, 0.0, 0.7); c *= max(s*s*0.7, m-0.95)/max(m,1e-4); return vec4(c,1.0)/(1.0+max(c.r,max(c.g,c.b))*0.35); } return vec4(c,1.0); }
      void main(){ vec3 a=S(-2.0,-2.0),b=S(0.0,-2.0),c=S(2.0,-2.0),d=S(-2.0,0.0),e=S(0.0,0.0),f=S(2.0,0.0),g=S(-2.0,2.0),h=S(0.0,2.0),i=S(2.0,2.0),j=S(-1.0,-1.0),k=S(1.0,-1.0),l=S(-1.0,1.0),m=S(1.0,1.0);
        vec4 s = K((j+k+l+m)*0.25)*0.5 + (K((a+b+d+e)*0.25)+K((b+c+e+f)*0.25)+K((d+e+g+h)*0.25)+K((e+f+h+i)*0.25))*0.125; gl_FragColor = vec4(s.rgb/s.a, 1.0); }`, val({ t: null, px: V2(), uFirst: 0 }));
    this.mUp = pass(/* glsl */`uniform sampler2D t; uniform vec2 px; uniform float uW; void main(){ vec3 s = texture2D(t,vUv).rgb*4.0; for (int i=0; i<4; i++) { float a = float(i)*1.5708; vec2 o = vec2(cos(a),sin(a)); s += texture2D(t,vUv+o*px).rgb*2.0 + texture2D(t,vUv+(o+vec2(-o.y,o.x))*px).rgb; } gl_FragColor = vec4(s/16.0*uW, 1.0); }`, val({ t: null, px: V2(), uW: 1 }), ADD);
    this.comp = pass(TONE + /* glsl */`uniform sampler2D t, tB, tE; uniform vec2 px; uniform float uT,uSpeed,uHeat,uFlash,uAb,uDim,uAsp,uFull,uBloom,uExpo; uniform vec3 uFlashC; uniform vec2 uC;
      float h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
      void main(){
        vec2 u = vUv, c = u-uC; float r = length(c*vec2(uAsp,1.0));
        float hz = uHeat*smoothstep(0.62,0.0,u.y)*smoothstep(0.12,0.55,abs(c.x)); u += vec2(sin(u.y*70.0+uT*9.0)+sin(u.y*31.0-uT*6.0), cos(u.x*60.0+uT*8.0))*0.0011*hz;
        float ab = (uAb+0.10)*r*r*0.0026; vec3 s = vec3(texture2D(t,u-c*ab).r, texture2D(t,u).g, texture2D(t,u+c*ab).b);
        if (uFull > 0.5) {   // restore the micro-contrast TAA softens; clamped to the local range so edges cannot ring
          vec3 n = texture2D(t,u+vec2(0.0,px.y)).rgb, o = texture2D(t,u-vec2(0.0,px.y)).rgb, e = texture2D(t,u+vec2(px.x,0.0)).rgb, w = texture2D(t,u-vec2(px.x,0.0)).rgb;
          s = clamp(s+(s-(n+o+e+w)*0.25)*0.45, min(s,min(min(n,o),min(e,w))), max(s,max(max(n,o),max(e,w))));
        }
        s += texture2D(tB,u).rgb*uBloom;
        float a = atan(c.y,c.x*uAsp), ln = h(vec2(floor(a*46.0),floor(uT*18.0))); s += vec3(0.55,0.75,1.0)*step(0.955,ln)*smoothstep(0.42,1.0,r)*uSpeed*0.13;
        s += uFlashC*uFlash*(0.05+0.75*r*r); if (uFull > 0.5) s *= texture2D(tE, vec2(0.5)).r;
        float q = 1.0+0.30*r*r; s *= mix(1.0, 1.0/(q*q), 0.95); s *= uDim;              // natural lens falloff
        s = aces(s*1.5*uExpo);
        float l = dot(s, vec3(0.2126,0.7152,0.0722)); s = mix(vec3(l), s, 1.07); s += vec3(-0.006,0.0,0.012)*(1.0-l)*(1.0-l); // cool the toe, keep neon saturated
        s = srgb(clamp(s,0.0,1.0)); float gr = h(gl_FragCoord.xy+fract(uT)*91.0)+h(gl_FragCoord.xy*1.7+fract(uT)*37.0)-1.0; s += gr*0.012*(1.0-0.6*l); gl_FragColor = vec4(s, 1.0);
      }`, val({ t: null, tB: null, tE: null, px: V2(), uT: 0, uSpeed: 0, uHeat: 0, uFlash: 0, uFlashC: new THREE.Vector3(1, 1, 1), uAb: 0, uDim: 1, uAsp: 1, uFull: this.lite ? 0 : 1, uBloom: 0.16, uExpo: 1, uC: new THREE.Vector2(0.5, 0.55) }));
    this.mir = pass(TONE + /* glsl */`uniform sampler2D t; uniform float uW;
      void main(){ vec2 u = vec2(1.0-vUv.x,vUv.y); vec3 c = texture2D(t,u).rgb, g = vec3(0.0); for (int i=0; i<4; i++) { vec2 o = vec2(i<2?-1.0:1.0,(i==0||i==2)?-1.0:1.0)*vec2(0.007,0.022); g += max(texture2D(t,u+o).rgb-0.8,0.0); } c += g*0.12;
        c = srgb(aces(c*1.9)); vec2 e = abs(vUv-0.5); c *= 1.0-0.4*smoothstep(0.36,0.5,max(e.x,e.y)); c += vec3(0.8,0.05,0.0)*uW*smoothstep(0.3,0.5,max(e.x,e.y)); gl_FragColor = vec4(c,1.0); }`, val({ t: this.mirror.texture, uW: 0 }));
  }

  setSize(w, h) {
    this.w = w; this.h = h; for (const [t, d] of this.all) t.setSize(Math.max(2, Math.ceil(w / d)), Math.max(2, Math.ceil(h / d)));
    const asp = Math.min(1.8, w / h); this.comp.uniforms.uAsp.value = asp; this.comp.uniforms.px.value.set(1 / w, 1 / h); this.cut = true;
    if (this.lite) return;
    const px = (m, t) => m.uniforms.px.value.set(1 / t.width, 1 / t.height); this.g.uRes.value.set(w, h);
    px(this.mAOB, this.ao[0]); px(this.mSSB, this.ss[0]); px(this.mTAA, this.lit); px(this.mTile, this.rt); px(this.mNb, this.tile[0]);
    this.mTile.uniforms.uAsp.value = this.mMB.uniforms.uAsp.value = w / h; this.mMB.uniforms.uTile.value.set(1 / this.tile[0].width, 1 / this.tile[0].height);
  }
  // drop all temporal state: camera cut, restart, resize
  reset() { this.cut = true; }
  // 2 = everything, 1 = no SSR, 0 = no SSR / AO; TAA, motion blur and bloom always run outside lite mode
  setTier(n) { if (!this.lite) this.tier = n; }
  draw(m, target) { this.quad.material = m; this.r.setRenderTarget(target); this.r.render(this.scene, this.cam); }

  // Sub-pixel jitter and last-frame matrices. dt = real seconds since the previous drawn frame.
  begin(scene, camera, dt) {
    scene.updateMatrixWorld(); camera.updateMatrixWorld();
    this.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (dt > 0.12 || camera.position.distanceToSquared(this.pos) > 196) this.cut = true;
    if (this.cut) { U.uPrevVP.value.copy(this.vp); U.uPrevT.value = U.uTime.value; }
    for (const m of MOVERS) if (this.cut || m.userData.fresh) { m.userData.prev.copy(m.matrixWorld); m.userData.fresh = !m.visible || !m.parent.visible; }
    this.pos.copy(camera.position); this.n = (this.n + 1) % 4096; U.uFrame.value = this.n;
  }
  end() { U.uPrevVP.value.copy(this.vp); U.uPrevT.value = U.uTime.value; for (const m of MOVERS) m.userData.prev.copy(m.matrixWorld); this.cut = false; }

  bloom(src) {
    const d = this.mDn.uniforms, up = this.mUp.uniforms; let from = src, w = this.w, h = this.h;
    this.bl.forEach((l, i) => { d.t.value = from; d.px.value.set(1 / w, 1 / h); d.uFirst.value = i ? 0 : 1; this.draw(this.mDn, l); from = l.texture; w = l.width; h = l.height; });
    for (let i = this.levels - 2; i >= 0; i--) { const s = this.bl[i + 1]; up.t.value = s.texture; up.px.value.set(1 / s.width, 1 / s.height); up.uW.value = 0.92; this.draw(this.mUp, this.bl[i]); }
    this.comp.uniforms.tB.value = this.bl[0].texture;
  }
  render(scene, camera, dt) {
    const r = this.r, c = this.comp.uniforms; this.begin(scene, camera, dt);
    if (this.lite) { U.uJit.value.set(0, 0); r.setRenderTarget(this.rt); r.clear(); r.render(scene, camera); this.bloom(this.rt.texture); c.t.value = this.rt.texture; this.draw(this.comp, null); this.end(); return; }
    const g = this.g, P = camera.projectionMatrix.elements, e8 = P[8], e9 = P[9], halton = (i, b) => { let f = 1, x = 0; while (i > 0) { f /= b; x += f * (i % b); i = (i / b) | 0; } return x; };
    const k = (this.n % 8) + 1, jx = (this.cut ? 0 : halton(k, 2) - 0.5) * 2 / this.w, jy = (this.cut ? 0 : halton(k, 3) - 0.5) * 2 / this.h;
    P[8] -= jx; P[9] -= jy; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert(); U.uJit.value.set(jx, jy);
    r.setRenderTarget(this.rt); r.clear(); r.render(scene, camera);
    g.uP.value.copy(camera.projectionMatrix); g.uIP.value.copy(camera.projectionMatrixInverse); g.uV.value.copy(camera.matrixWorldInverse); g.uFrame.value = this.n; g.uKey.value.copy(U.uKeyDir.value).transformDirection(camera.matrixWorldInverse);
    P[8] = e8; P[9] = e9; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    const L = this.mLit.uniforms;
    if (this.tier > 0) { this.draw(this.mAO, this.ao[0]); this.mAOB.uniforms.t.value = this.ao[0].texture; this.draw(this.mAOB, this.ao[1]); }
    if (this.tier > 1) { this.draw(this.mSSR, this.ss[0]); const u = this.mSSB.uniforms; u.t.value = this.ss[0].texture; u.tA.value = this.ao[1].texture; this.draw(this.mSSB, this.ss[1]); }
    const m = this.tmp.copy(U.uMoonDir.value); m.w = 0; m.applyMatrix4(this.vp); const sx = m.x / m.w * 0.5 + 0.5, sy = m.y / m.w * 0.5 + 0.5, off = Math.max(Math.abs(sx - 0.5), Math.abs(sy - 0.5));
    this.mSh.uniforms.uMoon.value.set(sx, sy, m.w > 0 ? Math.max(0, 1 - Math.max(0, off - 0.5) * 2.5) : 0); this.draw(this.mSh, this.shaft);
    L.tA.value = this.ao[1].texture; L.tR.value = this.ss[1].texture; L.tH.value = this.shaft.texture; L.uAO.value = this.tier > 0 ? 1 : 0; L.uSSR.value = this.tier > 1 ? 1 : 0; this.draw(this.mLit, this.lit);
    const prev = this.hist[this.flip], cur = this.hist[this.flip ^= 1], T = this.mTAA.uniforms; T.t.value = this.lit.texture; T.tHi.value = prev.texture; T.uCut.value = this.cut ? 1 : 0; this.draw(this.mTAA, cur);
    let out = cur; const shut = this.cut ? 0 : Math.min(1, (0.32 / 60) / Math.max(dt, 1e-3));   // 115-degree shutter at 60 Hz whatever the frame rate
    if (shut > 0) { this.mTile.uniforms.uSh.value = shut; this.draw(this.mTile, this.tile[0]); this.mNb.uniforms.t.value = this.tile[0].texture; this.draw(this.mNb, this.tile[1]); const M = this.mMB.uniforms; M.t.value = cur.texture; M.tT.value = this.tile[1].texture; this.draw(this.mMB, this.mb); out = this.mb; }
    this.bloom(out.texture);
    const E = this.mExp.uniforms, a = this.exp[this.flip], b = this.exp[this.flip ^ 1]; E.t.value = cur.texture; E.tP.value = b.texture; E.uK.value = this.cut ? 1 : 1 - Math.exp(-dt * 1.6); this.draw(this.mExp, a);
    c.t.value = out.texture; c.tE.value = a.texture; this.draw(this.comp, null); this.end();
  }
  renderMirror(scene, cam) { this.r.setRenderTarget(this.mirror); this.r.clear(); this.r.render(scene, cam); this.r.setRenderTarget(null); }
  blitMirror(rect, warn) {   // rect in CSS px, bottom-left origin
    const r = this.r; this.mir.uniforms.uW.value = warn; r.setRenderTarget(null); r.setViewport(rect.x, rect.y, rect.w, rect.h);
    this.quad.material = this.mir; r.render(this.scene, this.cam); r.setViewport(0, 0, rect.W, rect.H);
  }
}
