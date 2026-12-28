// Fully synthesised soundtrack + SFX. Safe with no audio device: every entry point is guarded.
const N = (m) => 440 * Math.pow(2, (m - 69) / 12);
const BPM = 126, SIX = 60 / BPM / 4;
const ROOTS = [33, 33, 29, 29, 36, 36, 31, 31];                        // Am  F  C  G (half-bars)
const CH = { 33: [57, 60, 64, 69], 29: [57, 60, 65, 69], 36: [55, 60, 64, 67], 31: [55, 59, 62, 67] };
const BASS = [0, 0, 12, 0, 0, 12, 0, 7, 0, 0, 12, 0, 7, 0, 12, 10];
const ARP = [0, 1, 2, 3, 2, 1, 3, 2, 0, 2, 1, 3, 2, 3, 1, 2];
const LEAD = [[76, 6], null, null, null, null, null, [74, 2], null, [72, 4], null, null, null, [71, 2], null, [72, 2], null, [69, 10], null, null, null, null, null, null, null, null, null, null, null, [67, 2], null, [69, 2], null,
  [79, 6], null, null, null, null, null, [76, 2], null, [74, 4], null, null, null, [72, 2], null, [74, 2], null, [71, 8], null, null, null, null, null, null, null, [74, 4], null, null, null, [76, 4], null, null, null];

export class Audio {
  constructor(muted) { this.muted = !!muted; this.ac = null; this.level = 0; this.mode = 'title'; this.step = 0; this.dead = false; this.voices = new Set(); }
  guard(fn) { if (!this.ac || this.dead) return; try { fn(this.ac, this.ac.currentTime); } catch (e) { /* audio must never break the game */ } }
  unlock() {
    if (this.dead) return;
    try {
      if (!this.ac) {
        const AC = window.AudioContext || window.webkitAudioContext; if (!AC) { this.dead = true; return; }
        const ac = (this.ac = new AC({ latencyHint: 'interactive' }));
        this.master = ac.createGain(); this.master.gain.value = this.muted ? 0 : 0.8; const cp = ac.createDynamicsCompressor(); cp.threshold.value = -14; cp.ratio.value = 5; cp.attack.value = 0.004; cp.release.value = 0.18; this.master.connect(cp); cp.connect(ac.destination);
        this.music = this.gain(0.55, this.master); this.duck = this.gain(1, this.music); this.sfx = this.gain(0.75, this.master); this.eng = this.gain(0, this.master);
        const len = ac.sampleRate * 2, nb = (this.noise = ac.createBuffer(1, len, ac.sampleRate)), d = nb.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        this.resetDelay(ac);
        this.buildEngine(ac); this.next = ac.currentTime + 0.08;
        this.timer = setInterval(() => this.schedule(), 25);
      }
      if (this.ac.state === 'suspended' && !this.paused) { const p = this.ac.resume(); if (p && p.catch) p.catch(() => {}); }
    } catch (e) { this.dead = true; }
  }
  gain(v, to) { const g = this.ac.createGain(); g.gain.value = v; if (to) g.connect(to); return g; }
  buildEngine(ac) {
    const lp = (this.eLP = ac.createBiquadFilter()); lp.type = 'lowpass'; lp.frequency.value = 500; lp.Q.value = 3; lp.connect(this.eng);
    this.osc = [['sawtooth', 1, 0.30], ['square', 0.5, 0.26], ['sawtooth', 1.503, 0.12]].map(([t, m, g]) => { const o = ac.createOscillator(); o.type = t; o.frequency.value = 60 * m; o.connect(this.gain(g, lp)); o.start(); return { o, m }; });
    const loop = (type, f, q) => { const s = ac.createBufferSource(); s.buffer = this.noise; s.loop = true; const b = ac.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; const g = this.gain(0, this.sfx); s.connect(b); b.connect(g); s.start(0, Math.random()); return { b, g }; };
    this.wind = loop('bandpass', 900, 0.6); this.tyre = loop('bandpass', 2100, 5); this.nitro = loop('bandpass', 1500, 0.9); this.rumble = loop('lowpass', 110, 1.5); this.scrapeN = loop('bandpass', 3800, 3);
    const s = ac.createOscillator(); s.type = 'sawtooth'; s.frequency.value = 760; this.sqG = this.gain(0, this.tyre.b); s.connect(this.sqG); s.start(); this.sq = s;
  }
  setMuted(m) { this.muted = m; this.guard((ac, t) => { this.master.gain.setTargetAtTime(m ? 0 : 0.8, t, 0.02); }); }
  pause(p) { this.paused = p; if (!this.ac || this.dead) return; try { const q = p ? this.ac.suspend() : this.ac.resume(); if (q && q.catch) q.catch(() => {}); } catch (e) { /* ignore */ } }
  // Short voices include notes scheduled ahead of the current playback time.
  voice(source) {
    this.voices.add(source);
    source.onended = () => this.voices.delete(source);
    return source;
  }
  resetDelay(ac) {
    // Break the old feedback loop as well as its path to the music bus.
    if (this.delay) this.delay.disconnect();
    const dl = (this.delay = ac.createDelay(1)); dl.delayTime.value = SIX * 3;
    const fb = this.gain(0.36, dl), lp = ac.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 2600; dl.connect(lp); lp.connect(fb); lp.connect(this.duck);
  }
  reset(title = false) {
    this.level = this.step = this.lastR = 0; this.mode = title ? 'title' : 'race';
    this.guard((ac, t) => {
      for (const voice of this.voices) {
        voice.disconnect();
        try { voice.stop(t); } catch { /* already ended */ }
      }
      this.voices.clear();
      this.resetDelay(ac);
      const reset = (param, value) => { param.cancelScheduledValues(t); param.setValueAtTime(value, t); };
      for (const l of [this.wind, this.tyre, this.nitro, this.rumble, this.scrapeN]) reset(l.g.gain, 0);
      for (const { o, m } of this.osc) reset(o.frequency, 60 * m);
      reset(this.eLP.frequency, 500); reset(this.wind.b.frequency, 900);
      reset(this.tyre.b.frequency, 2100); reset(this.nitro.b.frequency, 1500);
      reset(this.sq.frequency, 760); reset(this.sqG.gain, 0); reset(this.eng.gain, 0);
      reset(this.duck.gain, 1);
      this.next = t + 0.03;
    });
  }

  note(f, t, d, type, vol, cut, to, det = 0) {
    const ac = this.ac, o = ac.createOscillator(), g = ac.createGain(), b = ac.createBiquadFilter(); o.type = type; o.frequency.value = f; o.detune.value = det; b.type = 'lowpass'; b.Q.value = 4; b.frequency.setValueAtTime(cut, t); b.frequency.exponentialRampToValueAtTime(Math.max(90, cut * 0.28), t + d);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0008, t + d); o.connect(b); b.connect(g); g.connect(to); this.voice(o).start(t); o.stop(t + d + 0.02); return g;
  }
  hit(t, d, type, f, q, vol, to) { const ac = this.ac, s = ac.createBufferSource(), b = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = this.noise; b.type = type; b.frequency.value = f; b.Q.value = q; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0006, t + d); s.connect(b); b.connect(g); g.connect(to); this.voice(s).start(t, Math.random() * 1.5, d + 0.05); return b; }
  tone(t, f0, f1, d, type, vol, to) { const o = this.ac.createOscillator(), g = this.ac.createGain(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + d); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0006, t + d); o.connect(g); g.connect(to); this.voice(o).start(t); o.stop(t + d + 0.02); }

  schedule() {
    this.guard((ac, t) => {
      if (ac.state !== 'running') return; if (this.next < t - 0.2) this.next = t + 0.02;
      while (this.next < t + 0.13) { this.play(this.step, this.next); this.step = (this.step + 1) % 128; this.next += SIX; }
    });
  }
  play(st, t) {
    const race = this.mode === 'race', L = race ? 1 + this.level : 0, i = st % 16, half = Math.floor(st / 8), root = ROOTS[Math.floor(half / 2) % 8], ch = CH[root], D = this.duck;
    // bass (always racing)
    if (race) { const f = N(root + BASS[i]); this.note(f, t, SIX * 1.05, 'sawtooth', 0.30, 420 + L * 300 + (i % 4 === 0 ? 500 : 0), D); if (L >= 2) this.note(f * 0.5, t, SIX, 'square', 0.13, 260, D); }
    // drums
    if (race && i % 4 === 0) { this.tone(t, 165, 44, 0.20, 'sine', 0.95, this.music); this.hit(t, 0.012, 'highpass', 2500, 1, 0.25, this.music); D.gain.setValueAtTime(0.42, t); D.gain.linearRampToValueAtTime(1, t + SIX * 2.6); }
    if (race && (i === 4 || i === 12)) { this.hit(t, 0.17, 'bandpass', 1750, 0.8, L >= 2 ? 0.55 : 0.36, this.music); this.tone(t, 235, 140, 0.10, 'triangle', 0.28, this.music); }
    if (race && (i % 4 === 2 || (L >= 2 && i % 2 === 1))) this.hit(t, i % 4 === 2 ? 0.075 : 0.03, 'highpass', 8200, 0.8, i % 4 === 2 ? 0.17 : 0.08, this.music);
    if (L >= 3 && st % 32 > 27) this.hit(t, 0.08, 'bandpass', 1300 + (st % 4) * 280, 1.2, 0.34, this.music);
    // arp: attract + sector 2 onwards (whisper in sector 1)
    { const n = ch[ARP[i]] + 12, v = !race ? 0.055 : L === 1 ? 0.035 : 0.075; const g = this.note(N(n), t, SIX * 1.6, 'square', v, 1500 + L * 900, D); g.connect(this.delay); }
    // pad, one chord per bar
    if (i === 0) for (const n of ch.slice(0, 3)) for (const det of [-9, 8]) { const o = ac_osc(this.ac, 'sawtooth', N(n), det), g = this.ac.createGain(), b = this.ac.createBiquadFilter(), len = SIX * 16, v = race ? 0.016 + 0.009 * L : 0.035; b.type = 'lowpass'; b.frequency.setValueAtTime(500, t); b.frequency.linearRampToValueAtTime(900 + 500 * L, t + len * 0.6); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(v, t + 0.25); g.gain.setValueAtTime(v, t + len - 0.1); g.gain.linearRampToValueAtTime(0.0001, t + len + 0.25); o.connect(b); b.connect(g); g.connect(D); this.voice(o).start(t); o.stop(t + len + 0.3); }
    if (L >= 3) { const l = LEAD[st % 64]; if (l) for (const d of [-7, 7]) { const g = this.note(N(l[0]), t, SIX * l[1] * 1.3, 'sawtooth', 0.085, 4200, D, d); g.connect(this.delay); } }
  }

  // continuous car + world state, called every frame
  update(p, danger, racing) {
    this.guard((ac, t) => {
      const T = 0.05, v = p.speed, gear = Math.min(5, Math.floor(v / 14)), rev = 0.45 + 0.55 * ((v - gear * 14) / 14), f = 46 + gear * 9 + rev * (52 + gear * 5) + (p.boosting ? 26 : 0) + (p.airborne ? 34 : 0);
      for (const o of this.osc) o.o.frequency.setTargetAtTime(f * o.m, t, 0.045);
      this.eLP.frequency.setTargetAtTime(300 + v * 13 + (p.gas ? 500 : 0) + (p.boosting ? 1200 : 0), t, T); this.eng.gain.setTargetAtTime(racing ? 0.13 + (p.gas ? 0.055 : 0) : 0, t, 0.08);
      const s = (n, x) => n.g.gain.setTargetAtTime(racing ? x : 0, t, T);
      s(this.wind, Math.min(0.16, v * v * 0.0000205)); this.wind.b.frequency.setTargetAtTime(500 + v * 14, t, T);
      const dr = p.drifting && !p.airborne ? 1 : 0; s(this.tyre, dr * (0.16 + 0.05 * p.tier)); this.sqG.gain.setTargetAtTime(racing ? dr * 0.10 : 0, t, T); this.tyre.b.frequency.setTargetAtTime(1500 + p.tier * 330 + v * 5, t, 0.08); this.sq.frequency.setTargetAtTime(620 + p.tier * 110 + Math.sin(t * 31) * 40, t, 0.03);
      s(this.nitro, p.boosting ? 0.26 : 0); this.nitro.b.frequency.setTargetAtTime(p.boosting ? 2400 : 700, t, 0.12); s(this.rumble, 0.10 + 0.85 * danger); s(this.scrapeN, p.scrape ? 0.22 : 0);
    });
  }
  quiet() { this.guard((ac, t) => { this.eng.gain.setTargetAtTime(0, t, 0.1); for (const l of [this.wind, this.tyre, this.nitro, this.rumble, this.scrapeN]) l.g.gain.setTargetAtTime(0, t, 0.1); this.sqG.gain.setTargetAtTime(0, t, 0.05); }); }
  go() { this.guard((ac, t) => { this.tone(t, 440, 880, 0.12, 'square', 0.16, this.sfx); this.tone(t + 0.1, 880, 890, 0.3, 'square', 0.14, this.sfx); }); }
  ui() { this.guard((ac, t) => this.tone(t, 720, 960, 0.07, 'square', 0.10, this.sfx)); }
  tier(n) { this.guard((ac, t) => { const f = [0, 660, 880, 1320][n]; this.tone(t, f, f * 1.01, 0.12, 'triangle', 0.25, this.sfx); this.tone(t + 0.05, f * 1.5, f * 1.51, 0.16, 'triangle', 0.18, this.sfx); }); }
  whoosh(p) { this.guard((ac, t) => { const b = this.hit(t, 0.55, 'bandpass', 500, 0.8, 0.45 * p, this.sfx); b.frequency.setValueAtTime(400, t); b.frequency.exponentialRampToValueAtTime(5200, t + 0.35); this.tone(t, 90, 260, 0.35, 'sawtooth', 0.14 * p, this.sfx); }); }
  crunch(p) { this.guard((ac, t) => { this.hit(t, 0.22, 'bandpass', 900, 0.7, 0.7 * p, this.sfx); this.hit(t, 0.09, 'highpass', 3200, 0.8, 0.45 * p, this.sfx); for (const f of [311, 467, 743, 1187]) this.tone(t, f * (0.95 + Math.random() * 0.1), f * 0.93, 0.18 + Math.random() * 0.2, 'square', 0.055 * p, this.sfx); this.tone(t, 120, 45, 0.2, 'sine', 0.6 * p, this.sfx); }); }
  takedown() { this.crunch(1.2); this.guard((ac, t) => { this.tone(t + 0.04, 95, 28, 0.8, 'sine', 0.9, this.sfx); this.hit(t + 0.05, 0.9, 'lowpass', 700, 0.7, 0.7, this.sfx); [72, 76, 79, 84].forEach((n, i) => this.tone(t + 0.12 + i * 0.055, N(n), N(n), 0.22, 'square', 0.09, this.sfx)); }); }
  land(v) { this.guard((ac, t) => { this.tone(t, 130, 38, 0.3, 'sine', Math.min(1, v * 0.06), this.sfx); this.hit(t, 0.2, 'bandpass', 700, 0.7, 0.4, this.sfx); }); }
  rumbleHit(v = 0.5) { this.guard((ac, t) => { if (t - (this.lastR || 0) < 0.09) return; this.lastR = t; this.hit(t, 0.5, 'lowpass', 130 + Math.random() * 120, 1, v, this.sfx); }); }
  chime(m) { this.guard((ac, t) => { [69, 72, 76, 81, 84].slice(0, 2 + m).forEach((n, i) => { this.tone(t + i * 0.08, N(n), N(n), 0.5, 'triangle', 0.22, this.sfx); this.tone(t + i * 0.08, N(n + 12), N(n + 12), 0.3, 'sine', 0.09, this.sfx); }); }); }
  fail() { this.guard((ac, t) => { this.tone(t, 300, 40, 1.1, 'sawtooth', 0.28, this.sfx); this.hit(t, 1.4, 'lowpass', 420, 1, 0.8, this.sfx); }); }
}
function ac_osc(ac, type, f, det) { const o = ac.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = det; return o; }
