// Chase, attract, fall and finish cameras with speed FOV, banking, trauma shake.
import * as THREE from '../vendor/three.module.js';
import { frame, newFrame, clamp, smooth } from './trackdata.js';
const A = newFrame(), L = newFrame(), look = new THREE.Vector3(), pos = new THREE.Vector3(), up = new THREE.Vector3(), old = new THREE.Vector3();
const put = (F, l, y, o) => o.set(F.px + F.rx * l + F.ux * y, F.py + F.ry * l + F.uy * y, F.pz + F.rz * l + F.uz * y);
export class Rig {
  constructor(cam) { this.cam = cam; this.vel = new THREE.Vector3(); this.reset(); }
  reset() { this.vel.set(0, 0, 0); this.lat = 0; this.dist = 6.6; this.y = 0; this.fov = 62; this.trauma = 0; this.t = 0; this.roll = 0; this.snap = true; this.punch = 0; this.camS = -6.6; this.fallY = 3; this.landed = 0; }
  shake(v) { this.trauma = Math.min(1, this.trauma + v); }
  // slide the frame so the car clears the title lockup
  frameShift(x, y) {
    // Three derives aspect from the full frame passed to setViewOffset.
    const c = this.cam, w = c.aspect * 1000;
    if (x || y) c.setViewOffset(w, 1000, x * w, y * 1000, w, 1000);
    else if (c.view?.enabled) c.clearViewOffset();
  }
  setFov(base, dt) {
    const c = this.cam, portrait = c.aspect < 1; let f = base + this.punch; this.fov += (f - this.fov) * (this.snap ? 1 : Math.min(1, dt * 5.5));
    const v = portrait ? this.fov * 0.80 + 28 : this.fov; if (Math.abs(c.fov - v) > 0.01) { c.fov = v; c.updateProjectionMatrix(); }
  }
  finish(dt, sh) {
    const c = this.cam; this.t += dt; this.trauma = Math.max(0, this.trauma - dt * 1.7); this.punch *= Math.exp(-dt * 6); old.copy(c.position);
    const q = Math.min(1, this.trauma + sh), a = q * q, t = this.t; c.position.copy(pos); c.up.copy(up); c.lookAt(look);
    c.rotateX(Math.sin(t * 47) * 0.020 * a); c.rotateY(Math.sin(t * 53 + 2) * 0.020 * a); c.rotateZ(this.roll + Math.sin(t * 41 + 4) * 0.035 * a);
    c.position.x += Math.sin(t * 61) * 0.10 * a; c.position.y += Math.sin(t * 57 + 1) * 0.12 * a;
    if (dt > 0 && !this.snap) this.vel.subVectors(c.position, old).multiplyScalar(1 / Math.max(dt, 1e-3)).clampLength(0, 110); else if (this.snap) this.vel.set(0, 0, 0);
    this.snap = false; c.updateMatrixWorld();
  }
  chase(p, dt, sh) {
    this.frameShift(0, this.cam.aspect < 1 ? 0.075 : 0);
    const k = (r) => (this.snap ? 1 : 1 - Math.exp(-dt * r)), portrait = this.cam.aspect < 1;
    const sp = clamp(p.speed / 60, 0, 1.5), b = p.boosting ? 1 : 0;
    this.dist += ((portrait ? 8.6 : 6.3) + b * 0.9 + (p.airborne ? 2.6 : 0) - this.dist) * k(p.boosting || p.airborne ? 4 : 3);
    this.lat += (p.lat * 0.93 - this.lat) * k(7); this.y += (p.y * (p.airborne ? 0.72 : 0.9) - this.y) * k(9);
    this.camS = p.s - this.dist; frame(this.camS, A); frame(p.s + 13, L);
    put(A, this.lat - p.slip * 1.4, (portrait ? 3.1 : 2.45) + (p.airborne ? 0.9 : 0) * smooth(0, 0.4, p.airT) + this.y, pos);
    put(L, p.lat * 0.80, (portrait ? 0.3 : 0.75) + p.y * 0.55, look);
    up.set(A.ux * 0.6 + L.ux * 0.4, A.uy * 0.6 + L.uy * 0.4, A.uz * 0.6 + L.uz * 0.4).normalize();
    this.roll += (-p.latV * 0.0022 - (p.drifting ? p.slip * 0.075 : 0) - this.roll) * k(6);
    this.setFov(62 + 7 * smooth(0.75, 1.05, sp) + (b ? 17 * smooth(0.9, 1.3, sp) : 0), dt); this.finish(dt, sh);
  }
  fall(p, dt, sh) {   // hang at the broken edge and watch the car drop into the chasm
    this.frameShift(0, 0);
    this.camS += (p.s - 13 - this.camS) * Math.min(1, dt * 2.5); this.fallY = (this.fallY || 3) + (9.5 - (this.fallY || 3)) * Math.min(1, dt * 3); frame(this.camS, A); frame(p.s, L); this.roll *= 0.95;
    put(A, this.lat * 0.9, this.fallY, pos); put(L, p.lat, Math.max(p.y, -26), look); up.set(A.ux, A.uy, A.uz); this.setFov(66, dt); this.finish(dt, sh);
  }
  orbit(p, dt, sh, attract) {
    const t = this.t, portrait = this.cam.aspect < 1; this.frameShift(attract && !portrait ? -0.17 : 0, attract ? (portrait ? -0.17 : -0.06) : 0);
    // attract: sweep in front of the car looking back at the wave; finish: slow victory orbit
    const a = attract ? Math.PI + Math.sin(t * 0.16) * 0.85 + 0.12 : 0.5 + t * 0.28, r = (attract ? 8.6 + Math.sin(t * 0.21) * 1.6 : 7.4) * (portrait ? 1.35 : 1), h = attract ? 1.7 + 0.9 * Math.sin(t * 0.13 + 0.6) : 2.0 + 0.5 * Math.sin(t * 0.3);
    const s = p.s - Math.cos(a) * r; this.camS = s; frame(s, A); frame(p.s, L);
    put(A, clamp(p.lat + Math.sin(a) * r, -8.3, 8.3), h + p.y * 0.7, pos); put(L, p.lat, (attract ? (portrait ? 2.2 : 2.0) : 0.9) + p.y, look); up.set(L.ux * 0.4, 0.6 + L.uy * 0.4, L.uz * 0.4).normalize(); this.roll = 0;
    this.setFov(attract ? 58 : 54, dt); this.finish(dt, sh);
  }
}
