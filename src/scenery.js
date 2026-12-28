// Sky dome with a fractured moon, molten chasm floor, instanced skyline / canyon monoliths, holo billboards.
import * as THREE from '../vendor/three.module.js';
import { COMMON, mat, ADD, U } from './shaders.js';
import { PBR } from './pbr.js';
import { S0, S1, LEN, STAGE, frame, newFrame, rng, sectorAt, elev } from './trackdata.js';

export class Scenery {
  constructor(scene) {
    // --- sky ---
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 20), mat({
      side: THREE.BackSide, depthWrite: false,
      vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix*viewMatrix*vec4(position+cameraPosition,1.0); gl_Position = p.xyww; gPrev = vec4(position,0.0); }',
      fragmentShader: COMMON + /* glsl */`
      varying vec3 vD;
      void main(){
        vec3 d = normalize(vD); vec3 c = skyCol(d);
        // stars
        vec3 a = abs(d); vec2 q = d.y > 0.0 ? d.xz/(1.0+d.y) : vec2(0.0); vec2 g = q*150.0, id = floor(g), f = fract(g)-0.5;
        float h = h21(id); if (h > 0.965 && d.y > 0.0 && uDay < 0.6) { vec2 o = (vec2(h21(id+7.0),h21(id+13.0))-0.5)*0.6; c += vec3(0.8,0.85,1.0)*smoothstep(0.10,0.0,length(f-o))*(h-0.965)*22.0*smoothstep(0.05,0.35,d.y); }
        // nebula drift
        float n = texture2D(tNoise, q*0.7+uTime*0.0015).r, n2 = texture2D(tNoise, q*1.6-uTime*0.002).a;
        c += mix(uFogA,uFogB,n2)*smoothstep(0.45,0.95,n)*1.3*smoothstep(0.02,0.3,d.y)*(1.0-0.75*uDay);
        // daylight: high cirrus streaks catching the sun
        c += mix(uFogA, vec3(1.0), 0.5)*smoothstep(0.55,0.85,texture2D(tNoise, vec2(q.x*0.6+uTime*0.002, q.y*2.2)).g)*smoothstep(0.03,0.25,d.y)*0.35*uDay;
        // shattered moon: a disc split along a glowing fault, halves offset
        vec3 mz = uMoonDir, mx = normalize(cross(mz, vec3(0.0,1.0,0.0))), my = cross(mx, mz);
        vec2 m = vec2(dot(d,mx), dot(d,my))/max(dot(d,mz),1e-3)/0.155;
        if (dot(d,mz) > 0.0) {
          float jag = (texture2D(tNoise, vec2(m.y*0.16, 0.37)).r-0.5)*0.55, side = m.x + m.y*0.35 + jag;
          vec2 mo = m + (side > 0.0 ? vec2(-0.07,0.11) : vec2(0.07,-0.05)); float r = length(mo);
          float disc = smoothstep(1.0,0.985,r)*smoothstep(0.05,0.07,abs(side));
          float cr = texture2D(tNoise, mo*0.23+0.1).r*0.6 + texture2D(tNoise, mo*0.55).g*0.4;
          float lit = 0.45+0.55*smoothstep(-1.0,0.8,mo.y+mo.x*0.35);
          vec3 mc = mix(mix(vec3(0.55,0.42,0.66), vec3(1.0,0.86,0.92), cr)*lit*(0.62+0.38*cr), mix(vec3(5.0,3.4,1.9), vec3(7.0,6.4,5.6), uIce)*(0.85+0.15*cr), uDay);
          c = mix(c, mc*0.92 + uFogA*0.45, disc*smoothstep(-0.05,0.10,d.y));
          float inside = smoothstep(1.12,0.7,length(m));
          c += magma(smoothstep(0.075,0.0,abs(side))*inside*0.75);
          c += (uFogA*1.6+vec3(0.16,0.05,0.07))*exp(-max(length(m)-0.9,0.0)*2.1)*0.75;
          // debris field peeling off the fault
          vec2 dg = m*9.0; vec2 di = floor(dg); float dh = h21(di+3.0); if (dh > 0.80 && abs(m.x+m.y*0.35) < 0.5 && length(m) < 1.7 && length(m) > 0.98) c += vec3(0.7,0.5,0.6)*smoothstep(0.32*(dh-0.6),0.0,length(fract(dg)-0.5));
        }
        // distant ridgelines: mesas, peaks or caldera rims (city stages use the skyline in the reflections instead)
        if (uSkyline < 0.5) {
          float az = atan(d.x,-d.z), r1 = texture2D(tNoise, vec2(az*0.16, 0.3)).r, r2 = texture2D(tNoise, vec2(az*0.9, 0.7)).g;
          float ridge = 0.035 + 0.17*r1 + 0.035*r2*(0.4+uIce) - 0.02*(1.0-uIce)*step(0.6, r1);
          if (d.y < ridge) {
            float snow = uIce*smoothstep(ridge-0.06, ridge-0.012, d.y), band = 0.85+0.25*sin(d.y*160.0+r2*6.0)*(1.0-uIce);
            vec3 rk = uRock*band*(0.45+0.9*uDay)*(0.7+0.6*r2) + uChasm*0.10*smoothstep(ridge, -0.05, d.y);
            rk = mix(rk, vec3(1.25,1.35,1.55)*(0.6+0.5*r2), snow);
            float rim = smoothstep(ridge-0.008, ridge, d.y)*(1.0-uIce)*(1.0-uDay)*1.4;   // glowing caldera rim at night
            c = mix(c, mix(rk, hazeCol(d), 0.55 - 0.2*uIce), smoothstep(ridge, ridge-0.003, d.y)) + uChasm*rim*0.4;
          }
        }
        gl_FragColor = vec4(c, 1.0);
      }`,
    }));
    this.sky.frustumCulled = false; this.sky.renderOrder = 4; scene.add(this.sky);

    // --- chasm floor: slow lava river under crust plates ---
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400, 1, 1).rotateX(-Math.PI / 2), mat({
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix*vec4(position,1.0); vW = w.xyz; gPrev = w; gl_Position = projectionMatrix*viewMatrix*w; }',
      fragmentShader: COMMON + PBR + /* glsl */`
      varying vec3 vW;
      void main(){
        vec2 p = vW.xz*0.0042; vec2 w = texture2D(tNoise, p*0.7 + uTime*0.004).ga-0.5;
        float a = texture2D(tNoise, p + w*0.35 + vec2(0.0,uTime*0.006)).r, b = texture2D(tNoise, p*3.1 - w*0.5).a;
        float vein = smoothstep(0.13,0.0,abs(a-0.5)) + 0.5*smoothstep(0.07,0.0,abs(b-0.5));
        float pool = smoothstep(0.60,0.80,a);
        vec3 c = uFloor + uChasm*(0.16 + vein*1.25 + pool*2.0) + mix(vec3(1.0,0.7,0.2), vec3(0.6,0.9,1.0), uIce)*vein*vein*0.5;
        float d = length(vW-cameraPosition); vec3 dir = (vW-cameraPosition)/d;
        // cooled crust: rock-mapped, dark, catching the sky at grazing angles; molten channels stay emissive
        vec4 t = surf(2.0, vW.xz*0.021); vec3 N = normalize(vec3(t.x*2.0-1.0, 1.6, t.y*2.0-1.0)); float crust = 1.0-clamp(vein+pool, 0.0, 1.0);
        c = mix(c, c*(0.45+1.1*t.a), crust) + shade(mix(vec3(0.045,0.038,0.040), uRock2*0.8, uIce + 0.4*uDay)*(0.4+1.2*t.a), 0.0, mix(t.b*0.8, 0.15, uIce), N, vec3(0.0,1.0,0.0), -dir, vW, 1.0, vec3(0.0), vec3(0.0))*crust*0.6; gMask = 0.0; gSpec = vec3(0.0);
        gl_FragColor = vec4(mix(c, hazeCol(dir)+uChasm*0.16, 1.0-exp(-pow(d*uFogD*0.85,1.5))), 1.0);
      }`,
    }));
    this.floor.renderOrder = 3; this.floor.frustumCulled = false; scene.add(this.floor);
    this.scene = scene; this.build();
  }
  // (Re)build every layout-dependent mesh for the active stage. Materials are kept; geometry and instance buffers are released.
  build() {
    const scene = this.scene;
    if (this.city) { scene.remove(this.city); this.city.geometry.dispose(); this.city.dispose(); }
    if (this.holo) { scene.remove(this.holo); this.holo.geometry.dispose(); }
    this.buildCity(scene); this.buildHolos(scene);
    this.holo.visible = !!STAGE.look.holos;
  }

  buildCity(scene) {
    const R = rng(4242), f = newFrame(), g = newFrame(), pts = [], style = STAGE.look.city;
    for (let s = S0; s < S1; s += 40) { frame(s, g); pts.push([g.px, g.pz]); }
    const items = [];
    for (let s = S0; s < S1 + 700; s += 13) for (const side of [-1, 1]) {
      const ring = R(); if (R() < 0.22) continue;
      const w = 14 + R() * 26, off = 66 + ring * ring * 260; frame(Math.min(s, S1), f);
      const ex = Math.max(0, s - S1), x = f.px + f.rx * side * off + f.fx * ex, z = f.pz + f.rz * side * off + f.fz * ex;
      let ok = true; for (const p of pts) if (Math.hypot(p[0] - x, p[1] - z) < 46 + w * 0.8) { ok = false; break; }
      if (!ok) continue;
      const sec = sectorAt(s), y = elev(Math.min(s, S1)), r1 = R(), r2 = R(), r3 = R();
      // landmark set per arena: neon towers, red-rock mesas + spires, ice spires + peaks, basalt spires + rims
      const kind = style === 'towers' ? (r1 < 0.9 ? 0 : 1) : style === 'mesa' ? (r1 < 0.62 ? 1 : 2) : style === 'ice' ? (r1 < 0.75 ? 2 : 1) : (r1 < 0.7 ? 2 : 1);
      let hgt = (kind === 0 ? 14 + r2 * r2 * 120 : kind === 1 ? -8 + r2 * 78 : 8 + r2 * 95) * (0.7 + off / 260), wd = w, dd = 14 + r3 * 24;
      if (style === 'towers') hgt *= 1.25;
      if (style === 'mesa' && kind === 1) { wd *= 1.9; dd *= 1.9; hgt = 10 + r2 * 46; }
      if (style === 'ice') { wd *= kind === 2 ? 0.55 : 1.3; dd *= kind === 2 ? 0.55 : 1.3; hgt *= kind === 2 ? 1.35 : 1.6; }
      if (style === 'basalt') { wd *= kind === 2 ? 0.7 : 1.5; dd *= kind === 2 ? 0.7 : 1.5; hgt *= kind === 2 ? 1.15 : 0.7; }
      items.push({ x, z, y0: -110, h: 110 + y + hgt, w: wd, d: dd, rot: Math.atan2(f.fx, -f.fz) * -1 + (kind ? (R() - 0.5) * 1.6 : 0), kind, seed: R() });
    }
    const geo = new THREE.BoxGeometry(1, 1, 1, 1, 8, 1).translate(0, 0.5, 0);
    const sd = new Float32Array(items.length * 4), im = new THREE.InstancedMesh(geo, this.cityMat || (this.cityMat = mat({
      vertexShader: COMMON + /* glsl */`
      attribute vec4 aSeed; varying vec3 vW, vN, vL; flat varying vec3 vS; flat varying vec4 vSd; flat varying float vAx;
      void main(){
        vAx = abs(normal.x) > 0.5 ? 0.0 : 1.0;   // which wall this is, decided before the tower is rotated
        vec3 p = position; vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vL = p; vS = sc; vSd = aSeed;
        if (aSeed.y > 0.5) { // eroded monolith
          float l = floor(p.y*8.0+0.5); float r = h11(l*3.7+aSeed.x*91.0); float tp = mix(1.5, aSeed.y > 1.5 ? 0.32 : 0.72, p.y);
          p.xz *= tp*(0.78+0.44*r); p.xz += (vec2(h11(l+aSeed.x*17.0), h11(l*2.0+aSeed.x*31.0))-0.5)*0.35; p.y += p.y > 0.9 ? (p.x*0.25)*step(0.5,aSeed.y) : 0.0;
        } else if (p.y > 0.70) p.xz *= p.y > 0.9 ? 0.55 : 0.8;
        vec4 w = instanceMatrix*vec4(p,1.0); vW = w.xyz; gPrev = w; vN = mat3(instanceMatrix)*(normal/(sc*sc)); gl_Position = projectionMatrix*viewMatrix*w;
      }`,
      fragmentShader: COMMON + PBR + /* glsl */`
      varying vec3 vW, vN, vL; flat varying vec3 vS; flat varying vec4 vSd; flat varying float vAx;
      void main(){
        vec3 V = normalize(cameraPosition-vW), N = normalize(vN); float d = length(cameraPosition-vW), up = vW.y-uBaseY;
        vec3 c;
        if (vSd.y > 0.5) N = normalize(cross(dFdx(vW), dFdy(vW)));
        float rim = pow(1.0-max(dot(N,V),0.0), 3.0);
        vec3 under = uChasm*smoothstep(30.0,-90.0,up)*(0.55-0.45*N.y);
        float u = vAx; vec2 fc = vec2(mix(vL.z*vS.z, vL.x*vS.x, u), vL.y*vS.y);
        if (vSd.y < 0.5) {
          vec4 t = surf(3.0, fc/vec2(10.4,13.6)); vec3 Nb = bend(N, t.xy*2.0-1.0, 0.6), alb = vec3(0.050,0.048,0.066)*(0.3+1.4*t.a), glow = vec3(0.0); float ro = t.b;
          if (abs(N.y) < 0.5) {
            vec2 g = fc/vec2(2.6,3.4), id = floor(g), f = fract(g); vec2 fw = fwidth(g);
            float h = h21(id+vSd.x*57.0), fl = h21(vec2(floor(id.y/3.0), vSd.x*99.0));
            float on = step(0.66+0.22*fl, h); vec2 e = smoothstep(vec2(0.14)-fw, vec2(0.14)+fw, f)*smoothstep(vec2(0.86)+fw, vec2(0.86)-fw, f);
            // glazing: near-mirror panes, each tilted a hair so the skyline breaks up across the facade
            float pane = e.x*e.y*clamp(1.4-max(fw.x,fw.y), 0.0, 1.0); vec2 tl = (vec2(h, h21(id+3.3))-0.5)*0.05;
            Nb = normalize(mix(Nb, bend(N, tl, 1.0), pane)); ro = mix(ro, 0.07, pane); alb = mix(alb, vec3(0.012,0.014,0.020), pane);
            float win = on*e.x*e.y*(0.62+0.38*smoothstep(0.1,0.9,f.y)), avg = 0.13; win = mix(win, avg, clamp(max(fw.x,fw.y)*1.1-0.35, 0.0, 1.0));
            vec3 wc = mix(vec3(1.0,0.62,0.30), mix(vec3(0.35,0.8,1.3), uNeonA*0.6, step(0.8,vSd.z)), step(0.45,h21(vec2(id.y,vSd.x))));
            glow += wc*win*(0.28+0.68*h)*smoothstep(-70.0,-10.0,up);
            // corner neon + crown band
            float ex = min(fract(fc.x/vS.x+0.5), 1.0-fract(fc.x/vS.x+0.5)); vec3 nc = vSd.z > 0.5 ? uNeonA : uNeonB;
            float strip = smoothstep(0.022,0.008,ex)*step(0.62,vSd.w); float crown = smoothstep(1.2,0.5,abs(fc.y-vS.y*0.985))*step(0.35,vSd.w);
            glow += nc*(strip*(0.45+0.55*step(0.4,fract(fc.y*0.02-uTime*0.25+vSd.x))) + crown)*0.75*smoothstep(-60.0,0.0,up);
          }
          c = shade(alb, 0.0, ro, Nb, N, V, vW, 1.0, vec3(0.0), under*0.5) + glow;
        } else {
          float n = texture2D(tNoise, fc*0.012+vSd.x).r, n2 = texture2D(tNoise, vec2(fc.x*0.03, fc.y*0.006)+vSd.z).a;
          vec4 t = surf(2.0, fc*0.045+vSd.x), t2 = surf(2.0, fc*0.21); vec3 Nb = bend(N, (t.xy+t2.xy*0.5-0.75)*2.0, 1.1);
          float strata = 1.0 + (1.0-uIce)*0.32*sin(fc.y*0.55 + n*4.0);                    // sediment bands on rock
          vec3 alb = mix(uRock, uRock2, n2)*strata;
          float snow = uIce*smoothstep(0.55, 0.85, N.y + vL.y*0.35 + (n-0.5)*0.4);          // snow caps on ice / peaks
          alb = mix(alb, vec3(0.85,0.90,0.97), snow);
          c = shade(alb*(0.2+1.6*t.a), 0.0, mix(t.b, 0.10, uIce*(1.0-snow)), Nb, N, V, vW, 0.55+0.45*t.a*2.0*0.5, vec3(0.0), under*0.45);
          c += uNeonA*0.35*pow(1.0-max(dot(N,V),0.0), 2.0)*uIce*(1.0-snow);                  // light through the ice edges
          float seam = smoothstep(0.022, 0.0, abs(n-0.5))*smoothstep(0.35,0.75,n2+0.25*(1.0-vL.y));
          float pulse = 0.6+0.4*sin(uTime*1.4+vSd.x*30.0-fc.y*0.05);
          c += mix((vSd.y > 1.5 ? magma(0.32) : mix(uNeonB*0.30, magma(0.22), step(0.45,vSd.z))), uNeonA*0.25, uIce)*seam*pulse*(1.0-0.6*uDay);
        }
        c += hazeCol(-V)*rim*0.22;
        gl_FragColor = vec4(applyFog(c, vW), 1.0);
      }`,
    })), items.length);
    const o = new THREE.Object3D();
    items.forEach((b, i) => { o.position.set(b.x, b.y0, b.z); o.rotation.set(0, b.rot, 0); o.scale.set(b.w, b.h, b.d); o.updateMatrix(); im.setMatrixAt(i, o.matrix); sd.set([b.seed, b.kind, (b.seed * 7.13) % 1, (b.seed * 13.7) % 1], i * 4); });
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sd, 4)); im.frustumCulled = false; scene.add(im); this.city = im;
  }

  buildHolos(scene) {    // floating holographic signs, text drawn locally to a canvas atlas
    if (!this.holoTex) {
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 1024; const c = cv.getContext('2d');
    c.fillStyle = '#000'; c.fillRect(0, 0, 1024, 1024); c.textAlign = 'center'; c.textBaseline = 'middle';
    const L = ['FAULTLINE', 'NO WAY BACK', 'RUSH//3D', 'DRIFT OR DIE', '>>>>>', 'EVACUATE', 'SEISMIX', 'KEEP LEFT?'];
    L.forEach((t, i) => {
      const y = i * 128; c.strokeStyle = '#fff'; c.lineWidth = 5; c.strokeRect(14, y + 12, 996, 104);
      let fs = 92; do { c.font = `italic 900 ${fs}px "Arial Black","Liberation Sans","DejaVu Sans",Impact,sans-serif`; fs -= 4; } while (c.measureText(t).width > 930);
      c.fillStyle = '#fff'; c.fillText(t, 512, y + 68);
    });
    const tx = new THREE.CanvasTexture(cv); tx.generateMipmaps = true; tx.minFilter = THREE.LinearMipmapLinearFilter; tx.anisotropy = 4; this.holoTex = tx;
    }
    const tx = this.holoTex;
    const f = newFrame(), pos = [], uv = [], id = []; let k = 0;
    for (let s = 90; s < LEN + 100; s += 148, k++) {
      const side = k % 2 ? 1 : -1; frame(s, f); const off = side * (47 + (k % 3) * 5), y = 13 + (k % 4) * 4, w = 17, h = 4.4;
      const cx = f.px + f.rx * off, cy = f.py + y, cz = f.pz + f.rz * off, hd = Math.atan2(f.fx, -f.fz) - side * -0.35, rx = Math.cos(hd), rz = Math.sin(hd);
      const P = [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, -1, 0, 0], [1, 1, 1, 1], [-1, 1, 0, 1]], n = k % 8;
      for (const [a, b, u, v] of P) { pos.push(cx + rx * w * a, cy + h * b, cz + rz * w * a); uv.push(u, 1 - (n + 1 - v) / 8); id.push(k); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('aId', new THREE.Float32BufferAttribute(id, 1));
    const m = new THREE.Mesh(g, this.holoMat || (this.holoMat = mat({ ...ADD, side: THREE.DoubleSide, uniforms: { tMap: { value: tx } },
      vertexShader: 'attribute float aId; varying vec2 vU; flat varying float vI; varying vec3 vW; void main(){ vU=uv; vI=aId; vW=position; gl_Position=projectionMatrix*viewMatrix*vec4(position,1.0); }',
      fragmentShader: COMMON + `uniform sampler2D tMap; varying vec2 vU; flat varying float vI; varying vec3 vW;
      void main(){ float g = step(0.97, h11(floor(uTime*7.0)+vI)); vec2 u = vU; if (!gl_FrontFacing) u.x = 1.0-u.x; u.x += g*0.03*sin(vW.y*9.0);
        float t = texture2D(tMap,u).r, sl = 0.72+0.28*sin(vW.y*16.0-uTime*5.0); vec3 c = mod(vI,2.0)<1.0?uNeonA:uNeonB;
        float d = length(vW-cameraPosition); float f = exp(-pow(d*uFogD,1.4))*smoothstep(12.0,30.0,d);
        gl_FragColor = vec4(c*(t*0.62+0.035)*sl*f*(1.0-0.6*g), 1.0); }` })));
    m.frustumCulled = false; scene.add(m); this.holo = m;
  }
  update(cam) { this.floor.position.set(cam.position.x, -88, cam.position.z); }
}
