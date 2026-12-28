// Pooled, GPU-integrated effects. Everything is a ring buffer keyed by birth time, so reset() just
// invalidates births: nothing can outlive a restart.
import * as THREE from '../vendor/three.module.js';
import { COMMON, mat, ADD, U } from './shaders.js';
import { frame, newFrame, rng } from './trackdata.js';

const DEAD = -1e6, F = newFrame();
const quadGeo = (n) => { const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); g.instanceCount = n; return g; };
export const SPARK = 0, GLOW = 1, SMOKE = 2;

export class FX {
  constructor(scene, lite) {
    // --- particles --- (software GL pays per instance, so its pools are small)
    const MAX = this.capacity = lite ? 420 : 2200; this.random = rng(33); this.density = lite ? 0.4 : 1;
    this.head = 0; this.dirty = false; this.a = { aP: new Float32Array(MAX * 3), aV: new Float32Array(MAX * 3), aA: new Float32Array(MAX * 4), aC: new Float32Array(MAX * 3) };
    const g = quadGeo(MAX); this.attr = {}; for (const k in this.a) { const at = new THREE.InstancedBufferAttribute(this.a[k], this.a[k].length / MAX); at.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, at); this.attr[k] = at; }
    this.pts = this.add(scene, g, `attribute vec3 aP,aV,aC; attribute vec4 aA; varying vec2 vU; varying vec3 vC; varying float vK,vL;
      void main(){ float t=uTime-aA.x, l=t/max(aA.y,0.001); if(t<0.0||l>=1.0){ gl_Position=vec4(2.0,2.0,2.0,1.0); return; }
        float g=aA.w<0.5?17.0:aA.w<1.5?-2.0:-1.2, dr=aA.w<0.5?0.9:1.8; float it=(1.0-exp(-dr*t))/dr; vec3 p=aP+aV*it; p.y-=0.5*g*t*t; vec3 v=aV*exp(-dr*t); v.y-=g*t;
        vec4 q=viewMatrix*vec4(p,1.0); vec2 c=position.xy; vU=c; vK=aA.w; vL=l; vC=aC;
        if(aA.w<0.5){ vec3 vv=(viewMatrix*vec4(v,0.0)).xyz; float sp=length(vv.xy); vec2 d=sp>0.01?vv.xy/sp:vec2(0.0,1.0); float len=aA.z*0.5+min(sp*0.028,1.3); float w=aA.z*0.34*(1.0-l*0.6)*max(1.0,-q.z*0.055); vC*=smoothstep(1.5,6.5,-q.z); q.xy+=d*c.y*len+vec2(-d.y,d.x)*c.x*w; }
        else q.xy+=c*aA.z*(aA.w<1.5?(1.0-l*0.7):(0.5+l*1.8));
        gl_Position=projectionMatrix*q; }`,
      `varying vec2 vU; varying vec3 vC; varying float vK,vL;
      void main(){ float f; if(vK<0.5){ f=(1.0-abs(vU.x))*smoothstep(1.0,0.2,abs(vU.y)); f*=(1.0-vL*vL); gl_FragColor=vec4(mix(vC,max(max(vC.r,vC.g),vC.b)*vec3(1.0,0.9,0.8),0.45*pow(1.0-vL,6.0))*f,1.0); }
        else { float r=length(vU); f=smoothstep(1.0,0.0,r); f*=f; if(vK>1.5){ f*=0.35+texture2D(tNoise,vU*0.18+vC.rg*7.0+vL*0.1).r; f*=smoothstep(0.0,0.12,vL)*(1.0-vL); } else f*=1.0-vL; gl_FragColor=vec4(vC*f,1.0); } }`);
    // --- shock rings (road-plane) ---
    this.rings = Array.from({ length: 5 }, () => {
      const u = { uL: { value: 1 }, uCol: { value: new THREE.Vector3() } }, m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat({ ...ADD, side: THREE.DoubleSide, uniforms: u,
        vertexShader: 'varying vec2 vU; void main(){ vU=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
        fragmentShader: COMMON + 'uniform float uL; uniform vec3 uCol; varying vec2 vU; void main(){ float r=length(vU), w=0.16*(1.0-uL)+0.02; float f=smoothstep(w,0.0,abs(r-0.88+w*0.5)); float n=texture2D(tNoise,vec2(atan(vU.y,vU.x)*0.6,uL)).g; gl_FragColor=vec4(uCol*f*(0.4+n)*(1.0-uL)*(1.0-uL),1.0); }' }));
      m.visible = false; m.frustumCulled = false; scene.add(m); return { m, u, t: 9, life: 0.5, size: 5 };
    });
    this.buildRibbons(scene); this.buildAmbient(scene, lite);
  }
  add(scene, g, vs, fs, u) { const m = new THREE.Mesh(g, mat({ ...ADD, side: THREE.DoubleSide, uniforms: u || {}, vertexShader: COMMON + vs, fragmentShader: COMMON + fs })); m.frustumCulled = false; m.renderOrder = 6; scene.add(m); return m; }

  emit(p, vx, vy, vz, life, size, kind, r, g, b) {
    const i = this.head, a = this.a; this.head = (i + 1) % this.capacity; this.dirty = true;
    a.aP[i * 3] = p.x; a.aP[i * 3 + 1] = p.y; a.aP[i * 3 + 2] = p.z; a.aV[i * 3] = vx; a.aV[i * 3 + 1] = vy; a.aV[i * 3 + 2] = vz;
    a.aA[i * 4] = U.uTime.value - this.random() * 0.012; a.aA[i * 4 + 1] = life; a.aA[i * 4 + 2] = size; a.aA[i * 4 + 3] = kind; a.aC[i * 3] = r; a.aC[i * 3 + 1] = g; a.aC[i * 3 + 2] = b;
  }
  // spray sparks inheriting velocity (vf along track) plus sideways/upward kick
  sparks(p, s, n, vf, side, col, power = 1) {
    frame(s, F); n = Math.ceil(n * this.density);
    for (let i = 0; i < n; i++) {
      const f = vf * (0.45 + this.random() * 0.55), l = side * (2 + this.random() * 9 * power) + (this.random() - 0.5) * 5 * power, u = (1.5 + this.random() * 8) * power;
      const k = 0.6 + this.random() * 0.8;
      this.emit(p, F.fx * f + F.rx * l + F.ux * u, F.fy * f + F.ry * l + F.uy * u, F.fz * f + F.rz * l + F.uz * u, 0.25 + this.random() * 0.55 * power, 0.05 + this.random() * 0.06, SPARK, col[0] * k, col[1] * k, col[2] * k);
    }
  }
  puff(p, n, vx, vy, vz, spread, size, life, col, kind = SMOKE) { for (let i = 0; i < n; i++) this.emit(p, vx + (this.random() - 0.5) * spread, vy + (this.random() - 0.3) * spread * 0.6, vz + (this.random() - 0.5) * spread, life * (0.6 + this.random() * 0.7), size * (0.6 + this.random() * 0.8), kind, col[0], col[1], col[2]); }
  ring(s, lat, y, size, life, col) {
    const r = this.rings.reduce((a, b) => (a.t / a.life > b.t / b.life ? a : b)); r.t = 0; r.life = life; r.size = size; r.u.uCol.value.set(...col); frame(s, F);
    r.m.position.set(F.px + F.rx * lat + F.ux * (y + 0.12), F.py + F.ry * lat + F.uy * (y + 0.12), F.pz + F.rz * lat + F.uz * (y + 0.12));
    r.m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(F.rx, F.ry, F.rz), new THREE.Vector3(F.fx, F.fy, F.fz), new THREE.Vector3(F.ux, F.uy, F.uz))); r.m.visible = true;
  }

  buildRibbons(scene) {
    this.N = 44; this.RC = 12; const n = this.N * this.RC * 2, idx = [];
    this.rp = new Float32Array(n * 3); this.rc = new Float32Array(n * 4); const ru = new Float32Array(n);
    for (let r = 0; r < this.RC; r++) for (let i = 0; i < this.N; i++) { const v = (r * this.N + i) * 2; ru[v] = -1; ru[v + 1] = 1; if (i < this.N - 1) idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.rp, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('aC', new THREE.BufferAttribute(this.rc, 4).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('aU', new THREE.BufferAttribute(ru, 1)); g.setIndex(idx);
    this.rg = g; this.rm = this.add(scene, g, 'attribute vec4 aC; attribute float aU; varying vec4 vC; varying float vU,vD; void main(){ vC=aC; vU=aU; vec4 q=viewMatrix*vec4(position,1.0); vD=-q.z; gl_Position=projectionMatrix*q; }',
      'varying vec4 vC; varying float vU,vD; void main(){ float e=1.0-abs(vU); float core=smoothstep(0.55,1.0,e); gl_FragColor=vec4((vC.rgb*e*e+vec3(1.0,0.8,0.9)*core*max(max(vC.r,vC.g),vC.b)*0.22)*vC.a*smoothstep(1.5,9.0,vD)*exp(-vD*0.006),1.0); }');
    this.trail = Array.from({ length: this.RC }, () => ({ p: new Float32Array(this.N * 3), n: 0 }));
  }
  // write newest tail point; k = ribbon index
  ribbon(k, pos, col, inten, width, cam) {
    const T = this.trail[k], N = this.N, P = T.p;
    if (T.n === 0) { for (let i = 0; i < N; i++) { P[i * 3] = pos.x; P[i * 3 + 1] = pos.y; P[i * 3 + 2] = pos.z; } T.n = 2; }
    const dx = pos.x - P[3], dy = pos.y - P[4], dz = pos.z - P[5], d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > 6400) { T.n = 0; return this.ribbon(k, pos, col, inten, width, cam); }
    if (d2 > 1.7) { P.copyWithin(3, 0, (N - 1) * 3); T.n = Math.min(N, T.n + 1); }
    P[0] = pos.x; P[1] = pos.y; P[2] = pos.z;
    const o = k * N * 2;
    for (let i = 0; i < N; i++) {
      const j = Math.min(i, T.n - 1), a = Math.max(0, j - 1), b = Math.min(T.n - 1, j + 1);
      let tx = P[a * 3] - P[b * 3], ty = P[a * 3 + 1] - P[b * 3 + 1], tz = P[a * 3 + 2] - P[b * 3 + 2];
      const x = P[j * 3], y = P[j * 3 + 1], z = P[j * 3 + 2], vx = cam.x - x, vy = cam.y - y, vz = cam.z - z;
      let sx = ty * vz - tz * vy, sy = tz * vx - tx * vz, sz = tx * vy - ty * vx; const l = Math.hypot(sx, sy, sz) || 1, u = i / (N - 1), w = (width * (1 - u * 0.75)) / l; sx *= w; sy *= w; sz *= w;
      const v = (o + i * 2) * 3; this.rp[v] = x - sx; this.rp[v + 1] = y - sy; this.rp[v + 2] = z - sz; this.rp[v + 3] = x + sx; this.rp[v + 4] = y + sy; this.rp[v + 5] = z + sz;
      const al = i >= T.n ? 0 : inten * (1 - u) * (1 - u); for (const q of [0, 4]) { const c = (o + i * 2) * 4 + q; this.rc[c] = col[0]; this.rc[c + 1] = col[1]; this.rc[c + 2] = col[2]; this.rc[c + 3] = al; }
    }
  }
  clearRibbon(k) { this.trail[k].n = 0; this.rc.fill(0, k * this.N * 8, (k + 1) * this.N * 8); }

  buildAmbient(scene, lite) {
    const seeds = (g, n) => { const a = new Float32Array(n * 4); for (let i = 0; i < a.length; i++) a[i] = this.random(); g.setAttribute('aS', new THREE.InstancedBufferAttribute(a, 4)); return g; };
    this.ua = { uCam: { value: new THREE.Vector3() }, uVel: { value: new THREE.Vector3() }, uA: { value: 1 } };
    // rain: stateless streaks wrapped around the camera
    this.rain = this.add(scene, seeds(quadGeo(lite ? 110 : 700), lite ? 110 : 700), `attribute vec4 aS; uniform vec3 uCam,uVel; varying vec2 vU; varying float vA;
      void main(){ vec3 B=vec3(46.0,20.0,46.0), rv=vec3(-3.0,-26.0,2.0); vec3 p=(fract(aS.xyz+(rv*uTime*(0.8+0.4*aS.w)-uCam)/B)-0.5)*B; vec3 w=uCam+p; vec3 d=normalize(rv-uVel*0.8), v=normalize(-p), s=normalize(cross(d,v)); float L=0.35+length(uVel)*0.010;
        w+=d*position.y*L+s*position.x*0.011*max(1.0,length(p)*0.10); vU=position.xy; vA=smoothstep(23.0,12.0,length(p))*smoothstep(1.0,4.0,length(p)); gl_Position=projectionMatrix*viewMatrix*vec4(w,1.0); }`,
      'varying vec2 vU; varying float vA; void main(){ gl_FragColor=vec4((uFogA+uFogB+vec3(0.10,0.12,0.16))*0.55*vA*(1.0-abs(vU.y))*(1.0-abs(vU.x)),1.0); }', this.ua);
    // embers rising out of the chasm
    const ne = lite ? 90 : 520; this.emb = this.add(scene, seeds(quadGeo(ne), ne), `attribute vec4 aS; uniform vec3 uCam; varying vec2 vU; varying float vA;
      void main(){ vec3 B=vec3(120.0,52.0,120.0); vec3 rv=vec3(1.5,4.0+5.0*aS.w,0.5); vec3 p=(fract(aS.xyz+(rv*uTime-uCam)/B)-0.5)*B; p.x+=sin(uTime*1.3+aS.w*40.0)*1.5; vec3 w=uCam+p; float d=length(p);
        vec4 q=viewMatrix*vec4(w,1.0); q.xy+=position.xy*(0.05+0.09*aS.w*aS.w)*max(1.0,d*0.028); vU=position.xy; vA=smoothstep(60.0,35.0,d)*smoothstep(3.0,9.0,d)*(0.5+0.5*sin(uTime*(3.0+6.0*aS.w)+aS.x*50.0))*smoothstep(26.0,-10.0,p.y); gl_Position=projectionMatrix*q; }`,
      'uniform float uA; varying vec2 vU; varying float vA; void main(){ float f=max(0.0,1.0-length(vU)); gl_FragColor=vec4(vec3(3.4,0.85,0.14)*f*vA*uA,1.0); }', this.ua);
    // slipstream / boost wind tunnel around the hero
    const ns = lite ? 40 : 90; this.us = { uP: { value: new THREE.Vector3() }, uF: { value: new THREE.Vector3() }, uR: { value: new THREE.Vector3() }, uUu: { value: new THREE.Vector3() }, uPh: { value: 0 }, uDraft: { value: 0 }, uBoost: { value: 0 } };
    this.wind = this.add(scene, seeds(quadGeo(ns), ns), `attribute vec4 aS; uniform vec3 uP,uF,uR,uUu; uniform float uPh,uDraft,uBoost; varying vec2 vU; varying float vA; varying float vD;
      void main(){ float a=aS.x*3.9-0.38, dr=step(aS.w,0.55); float r=dr>0.5?1.35+0.7*aS.y:2.6+4.2*aS.y; float z=fract(aS.z+uPh*(0.6+0.5*aS.w)); float zz=mix(20.0,-9.0,z);
        vec3 c=uP+uR*cos(a)*r*(dr>0.5?1.0:1.4)+uUu*(0.35+max(sin(a),-0.05)*r*0.85)+uF*zz; float L=dr>0.5?2.6:3.4; vec3 v=normalize(cameraPosition-c), s=normalize(cross(uF,v)); vec3 w=c+uF*position.y*L+s*position.x*0.022;
        vU=position.xy; vD=dr; vA=(dr>0.5?uDraft*0.8:uBoost*0.55)*smoothstep(1.5,9.0,length(cameraPosition-w))*smoothstep(0.0,0.2,z)*smoothstep(1.0,0.75,z); gl_Position=projectionMatrix*viewMatrix*vec4(w,1.0); }`,
      'varying vec2 vU; varying float vA; varying float vD; void main(){ gl_FragColor=vec4(mix(vec3(0.8,1.0,1.7),vec3(0.45,1.7,2.3),vD)*vA*(1.0-abs(vU.y))*(1.0-abs(vU.x)),1.0); }', this.us);
  }
  update(dt, cam, vel) {
    if (this.dirty) { for (const k in this.attr) this.attr[k].needsUpdate = true; this.dirty = false; }
    this.rg.attributes.position.needsUpdate = true; this.rg.attributes.aC.needsUpdate = true;
    for (const r of this.rings) if (r.m.visible) { r.t += dt; const l = r.t / r.life; if (l >= 1) r.m.visible = false; else { r.u.uL.value = l; r.m.scale.setScalar(r.size * (0.15 + 0.85 * (1 - (1 - l) * (1 - l)))); } }
    this.ua.uCam.value.copy(cam.position); this.ua.uVel.value.copy(vel);
  }
  windAt(car, draft, boost, dt) {
    frame(car.s, F); this.us.uP.value.set(F.px + F.rx * car.lat + F.ux * car.y, F.py + F.ry * car.lat + F.uy * car.y, F.pz + F.rz * car.lat + F.uz * car.y);
    this.us.uF.value.set(F.fx, F.fy, F.fz); this.us.uR.value.set(F.rx, F.ry, F.rz); this.us.uUu.value.set(F.ux, F.uy, F.uz); this.us.uPh.value = (this.us.uPh.value + dt * 2.6) % 1000; this.us.uDraft.value = draft; this.us.uBoost.value = boost; this.wind.visible = draft + boost > 0.01;
  }
  reset() {
    this.random = rng(33);
    this.rp.fill(0);
    this.wind.visible = false;
    this.us.uPh.value = 0;
    this.ua.uVel.value.set(0, 0, 0);
    for (let i = 0; i < this.capacity; i++) this.a.aA[i * 4] = DEAD; this.head = 0; this.dirty = true;
    for (const r of this.rings) { r.m.visible = false; r.t = 9; }
    for (let k = 0; k < this.RC; k++) this.clearRibbon(k); this.us.uDraft.value = this.us.uBoost.value = 0;
  }
  live(kind) { let n = 0; const t = U.uTime.value; for (let i = 0; i < this.capacity; i++) { const b = this.a.aA[i * 4]; if ((kind === undefined || kind === this.a.aA[i * 4 + 3]) && t >= b && t - b < this.a.aA[i * 4 + 1]) n++; } return n; }
}
