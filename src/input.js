// Keyboard + touch -> one plain input record.
const KEYS = { KeyW: 'gas', ArrowUp: 'gas', KeyS: 'brake', ArrowDown: 'brake', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', Space: 'drift', ShiftLeft: 'drift', ShiftRight: 'drift', KeyE: 'boost', KeyX: 'boost', ControlLeft: 'boost', ControlRight: 'boost' };
export class Input {
  constructor(on) {
    this.held = new Map(); this.touch = { left: 0, right: 0, drift: 0, boost: 0, brake: 0 }; this.autoGas = false;
    addEventListener('keydown', (e) => {
      if (e.metaKey || e.altKey) return; const k = KEYS[e.code];
      if (k || e.code === 'Enter') e.preventDefault();
      if (!e.repeat) { on(e.code); if (k) this.held.set(e.code, k); }
    });
    addEventListener('keyup', (e) => { this.held.delete(e.code); });
    addEventListener('blur', () => this.clear());
    addEventListener('contextmenu', (e) => e.preventDefault());
    // Ctrl is a boost key and W is throttle: stop Ctrl+W from silently ending a run.
    addEventListener('beforeunload', (e) => { if (this.held.has('ControlLeft') || this.held.has('ControlRight')) { e.preventDefault(); e.returnValue = ''; } });
    const root = document.getElementById('touch'), ptr = new Map(), btns = [...root.querySelectorAll('button')];
    const sync = () => { for (const k in this.touch) this.touch[k] = 0; for (const b of ptr.values()) if (b) this.touch[b.dataset.k] = 1; for (const b of btns) b.classList.toggle('on', !!this.touch[b.dataset.k]); };
    const find = (e) => { const t = document.elementFromPoint(e.clientX, e.clientY); return t && t.closest ? t.closest('#touch button') : null; };
    root.addEventListener('pointerdown', (e) => { e.preventDefault(); on('Touch'); if (e.target.releasePointerCapture) try { e.target.releasePointerCapture(e.pointerId); } catch (_) { /* fine */ } ptr.set(e.pointerId, find(e)); sync(); });
    addEventListener('pointermove', (e) => { if (ptr.has(e.pointerId)) { ptr.set(e.pointerId, find(e)); sync(); } });
    for (const n of ['pointerup', 'pointercancel']) addEventListener(n, (e) => { if (ptr.delete(e.pointerId)) sync(); });
    this.dropTouch = () => { ptr.clear(); sync(); };
  }
  clear() { this.held.clear(); this.dropTouch(); }
  has(a) { for (const v of this.held.values()) if (v === a) return true; return false; }
  read(o, touchMode) {
    const t = this.touch; o.steer = (this.has('right') || t.right ? 1 : 0) - (this.has('left') || t.left ? 1 : 0);
    o.brake = this.has('brake') || !!t.brake; o.gas = !o.brake && (this.has('gas') || touchMode || this.autoGas); o.drift = this.has('drift') || !!t.drift; o.boost = this.has('boost') || !!t.boost; return o;
  }
}
