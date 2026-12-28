// DOM HUD. Writes only when a value changes; reset() clears every transient element synchronously.
import { SECTORS, LEN, clamp } from './trackdata.js';
import { TIERS, medalFor } from './physics.js';
const $ = (s) => document.querySelector(s);
const finite = (n) => Number.isFinite(n) ? n : 0;
const scoreText = (score) => Math.round(finite(score)).toLocaleString('en-US');
export function fmt(t) {
  const cs = Math.round(finite(t) * 100);
  if (t <= 0 || !Number.isSafeInteger(cs) || !Number.isFinite(t)) return '--';
  return `${Math.floor(cs / 6000)}:${((cs % 6000) / 100).toFixed(2).padStart(5, '0')}`;
}
const TN = ['DRIFT', 'TIER 1', 'TIER 2', 'TIER 3'];
export const MEDALS = ['No medal', 'Bronze', 'Silver', 'Gold'];
export class Hud {
  constructor() {
    this.e = { pos: $('#pos'), posB: $('#pos b'), time: $('#time'), delta: $('#delta'), wave: $('#wave'), waveN: $('#waveN'), waveB: $('#waveB'), sec: $('#secName'), prog: [...document.querySelectorAll('#prog i')], med: [...document.querySelectorAll('#prog u')], td: $('#td b'), score: $('#score'), toast: $('#toast'), drift: $('#drift'), tier: $('#tierName'), pips: [...document.querySelectorAll('#drift .pip i')], combo: $('#combo'), comboB: $('#combo b'), comboI: $('#combo .bar i'), draft: $('#draft'), draftI: $('#draft .bar i'), spd: $('#spd b'), boost: $('#boost'), boostI: $('#boost .bar i'), mirror: $('#mirror') };
    this.c = new Map(); this.timer = 0;
  }
  text(el, v) { if (this.c.get(el) !== v) { this.c.set(el, v); el.textContent = v; } }
  cls(el, v) { const k = el.id + '.c'; if (this.c.get(k) !== v) { this.c.set(k, v); el.className = v; } }
  sx(el, v) { v = Math.round(clamp(finite(v), 0, 1) * 250) / 250; const k = this.key(el); if (this.c.get(k) !== v) { this.c.set(k, v); el.style.transform = `scaleX(${v})`; } }
  key(el) { return el.__k || (el.__k = Symbol('k')); }
  reset(sim) {
    this.e.toast.replaceChildren(); this.c.clear(); this.lastCombo = 0; this.lastPos = 0;
    this.text(this.e.comboB, ''); this.sx(this.e.comboI, 0);
    this.update(sim, null);
  }
  toast(t, sub, color, big) {
    const d = document.createElement('div'); d.textContent = t; if (big) d.className = 'big'; else if (color) d.style.color = color;
    if (sub) { const s = document.createElement('small'); s.textContent = sub; d.append(s); }
    d.addEventListener('animationend', () => d.remove()); this.e.toast.replaceChildren(d);
  }
  update(sim, delta) {
    const tc = sim.finished || sim.p.falling ? 'hidden' : 'visible'; if (this.c.get('tc') !== tc) { this.c.set('tc', tc); document.getElementById('tc').style.visibility = tc; }
    const e = this.e, p = sim.p;
    if (!Number.isFinite(delta)) delta = null;
    this.text(e.posB, String(finite(sim.position))); this.cls(e.pos, sim.position < this.lastPos ? 'up' : this.lastPos === sim.position ? (e.pos.className) : ''); this.lastPos = sim.position;
    const time = fmt(sim.finished ? sim.finishTime : sim.time);
    this.text(e.time, time === '--' ? '0:00.00' : time);
    this.text(e.delta, delta === null ? '' : `${delta > 0 ? '+' : '\u2212'}${Math.abs(delta).toFixed(2)}`); this.cls(e.delta, delta === null ? '' : delta > 0 ? 'bad' : 'good');
    const gap = Math.max(0, finite(p.s - sim.collapseS)); this.text(e.waveN, `-${Math.round(gap)}m`); this.cls(e.wave, gap < 25 ? 'crit' : gap < 45 ? 'warn' : ''); this.sx(e.waveB, 1 - gap / 100);
    this.text(e.sec, SECTORS[sim.sector].name);
    for (let i = 0; i < 3; i++) { const q = SECTORS[i]; this.sx(e.prog[i], (p.s - q.s0) / (q.s1 - q.s0)); const c = sim.medals[i] ? 'm' + sim.medals[i] : ''; if (e.med[i].className !== c) e.med[i].className = c; }
    this.text(e.td, String(finite(sim.takedowns))); this.text(e.score, scoreText(sim.score));
    this.cls(e.drift, p.drifting ? 'on t' + p.tier : 't' + p.tier); this.text(e.tier, TN[p.tier]);
    for (let i = 0; i < 3; i++) this.sx(e.pips[i], (p.charge - (i ? TIERS[i - 1] : 0)) / (TIERS[i] - (i ? TIERS[i - 1] : 0)));
    const cb = finite(p.combo) > 1; this.cls(e.combo, cb ? (p.combo !== this.lastCombo ? 'on pop' : e.combo.className) : ''); this.lastCombo = p.combo; if (cb) { this.text(e.comboB, 'x' + p.combo); this.sx(e.comboI, p.comboT / 4.5); }
    this.cls(e.draft, p.draft > 0.06 ? 'on' : ''); this.sx(e.draftI, p.draft);
    this.text(e.spd, String(Math.round(finite(p.speed * 3.6)))); this.sx(e.boostI, p.boost); this.cls(e.boost, p.boosting ? 'hot' : p.boost > 0.98 ? 'full' : '');
  }
  results(sim, save, newBest, noSave) {
    const win = sim.finished, ord = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
    $('.card').classList.toggle('win', win);
    $('#rTitle').textContent = win ? `You escaped ${ord[sim.finishPos]}` : sim.cause === 'COLLAPSE' ? 'Swallowed' : 'Into the chasm';
    $('#rCause').textContent = win ? (sim.finishPos === 1 ? 'First across the line. The highway is gone behind you.' : 'You made it out. Not everyone did.') : `${sim.cause === 'COLLAPSE' ? 'The collapse caught you' : 'You fell'} at ${scoreText(sim.p.s)} m of ${LEN.toLocaleString('en-US')} m.`;
    $('#rRank').style.display = win ? '' : 'none'; const rk = sim.rank(); $('#rRank b').textContent = rk; $('#rRank').title = 'Rank combines finish place, sector medals, takedowns, and x3+ drift combo'; const pts = (7 - sim.finishPos) + sim.medals.reduce((a, b) => a + b, 0) + Math.min(4, sim.takedowns) + (sim.maxCombo >= 3 ? 1 : 0); const nextT = rk === 'S' ? 'Max rank' : rk === 'A' ? `S: +${17 - pts} pts` : rk === 'B' ? `A: +${13 - pts} pts` : `B: +${9 - pts} pts`; let rh = $('#rRank small'); if (!rh) { rh = document.createElement('small'); $('#rRank').append(rh); } rh.textContent = nextT;
    $('#rTime b').textContent = fmt(win ? sim.finishTime : sim.time); $('#rBest').textContent = newBest ? 'New best time' : save.best ? `Best ${fmt(save.best)}${save.score ? ' \u00b7 ' + scoreText(save.score) + ' pts' : ''}` : noSave ? 'Demo run, not saved' : '';
    $('#rSec').replaceChildren(...SECTORS.map((s, i) => { const d = document.createElement('div'), n = document.createElement('span'), u = document.createElement('u'), b = document.createElement('b'), t = finite(sim.sectorTimes[i]); n.className = 'secLbl'; n.textContent = s.name; if (t) u.className = 'm' + medalFor(i, t); b.textContent = t ? t.toFixed(2) + 's' : '--'; d.append(n, u, t ? MEDALS[medalFor(i, t)] : 'Not reached', b); return d; }));
    $('#rStats').replaceChildren(...[['Takedowns', finite(sim.takedowns)], ['Best drift combo', 'x' + finite(sim.maxCombo)], ['Longest jump', finite(sim.maxAir).toFixed(2) + 's'], ['Score', scoreText(sim.score)]].map(([k, v]) => { const d = document.createElement('div'), a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = k; b.textContent = v; d.append(a, b); return d; }));
  }
}
