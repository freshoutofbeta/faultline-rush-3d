import * as THREE from '../vendor/three.module.js';
import { LEN, SECTORS, STAGE, setStage, sectorAt, clamp, smooth, frame, newFrame, elev, rampHeight, rampPitch, hash } from './trackdata.js';
import { STAGES, STAGE_IDS, stageById } from './stages.js';
import { Sim, autopilot, newInput, parGhost, sampleGhost, GHOST_DT, VMAX } from './physics.js';
import { RIVALS } from './rivals.js';
import { U, setPalette, applyLook, buildTextures } from './shaders.js';
import { bakeEnvironments, buildMaterials, MoonShadow } from './pbr.js';
import { Track } from './track.js';
import { Scenery } from './scenery.js';
import { CarView } from './cars.js';
import { PostFX } from './postfx.js';
import { FX, SPARK, GLOW, SMOKE } from './fx.js';
import { Audio } from './audio.js';
import { Input } from './input.js';
import { Rig } from './camera.js';
import { Hud, fmt } from './hud.js';

const $ = (s) => document.querySelector(s), Q = new URLSearchParams(location.search);
const KEY = 'faultline-rush-3d.v1';
const save = (() => {
  // best / ghost / medals / score are Stage 1 (canyon), exactly as before stages existed; the other stages
  // keep theirs in bests / ghosts / scores, keyed by stage id. unlocked is the real progression.
  const d = { best: 0, ghost: null, medals: [0, 0, 0], score: 0, muted: false, autoGas: false, touch: null, quality: null, stage: 'canyon', unlocked: ['canyon'], bests: {}, scores: {}, ghosts: {} };
  try {
    const j = JSON.parse(localStorage.getItem(KEY));
    if (!j || typeof j !== 'object') return d;
    if (Number.isFinite(j.best) && j.best > 0 && j.best < 3600) d.best = j.best;
    if (Number.isSafeInteger(j.score) && j.score > 0) d.score = j.score;
    if (Array.isArray(j.medals) && j.medals.length === 3 && j.medals.every(m => Number.isInteger(m) && m >= 0 && m <= 3)) d.medals = j.medals;
    d.autoGas = j.autoGas === true; d.muted = j.muted === true;
    if (typeof j.touch === 'boolean') d.touch = j.touch; if (j.quality === 'high' || j.quality === 'low') d.quality = j.quality;
    if (d.best && validGhost(j.ghost, LEN)) d.ghost = j.ghost;
    if (Array.isArray(j.unlocked)) d.unlocked = STAGE_IDS.filter((id, i) => i === 0 || j.unlocked.includes(id));
    for (const id of STAGE_IDS.slice(1)) {
      const len = stageById(id).layout.len, b = j.bests && j.bests[id], sc = j.scores && j.scores[id], g = j.ghosts && j.ghosts[id];
      if (Number.isFinite(b) && b > 0 && b < 3600) { d.bests[id] = b; if (validGhost(g, len)) d.ghosts[id] = g; }
      if (Number.isSafeInteger(sc) && sc > 0) d.scores[id] = sc;
    }
    if (typeof j.stage === 'string' && d.unlocked.includes(j.stage)) d.stage = j.stage;
  } catch { /* malformed or blocked storage */ }
  return d;
})();
function validGhost(g, len) {
  return Array.isArray(g) && g.length >= 8 && g.length % 4 === 0 &&
    g.every((v, i) => Number.isFinite(v) && (i % 4 === 0 ? v >= 0 && v <= len + 1 && (i === 0 || v >= g[i - 4]) : Math.abs(v) <= 16));
}
// Per-stage records; canyon reads and writes the legacy fields so old saves and tools keep working.
const rec = {
  best: (id) => (id === 'canyon' ? save.best : save.bests[id] || 0),
  score: (id) => (id === 'canyon' ? save.score : save.scores[id] || 0),
  ghost: (id) => (id === 'canyon' ? save.ghost : save.ghosts[id] || null),
};
// Test / preview helpers: ?unlockAll=1 opens every stage for this session only (never saved); ?stage=id picks one.
const unlockAll = Q.get('unlockAll') === '1';
const isUnlocked = (id) => unlockAll || save.unlocked.includes(id);
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(save)); } catch (e) { /* storage blocked */ } };

{ const want = Q.get('stage'); const id = want && stageById(want) && isUnlocked(want) ? want : isUnlocked(save.stage) ? save.stage : 'canyon'; setStage(id); applyLook(STAGE.look); }

// ---------- renderer ----------
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas: $('#gl'), antialias: false, powerPreference: 'high-performance', stencil: false }); } catch (e) { $('#fatal').hidden = false; $('#fatal').textContent = 'Faultline Rush 3D needs WebGL 2. Turn on hardware acceleration in your browser settings, then reload.'; throw e; }
renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.autoClear = false; renderer.setClearColor(0, 1);
const gpuName = (() => { try { const g = renderer.getContext(), x = g.getExtension('WEBGL_debug_renderer_info'); return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : ''; } catch (e) { return ''; } })();
// Quality: ?q=low|high wins, then the saved choice, then Low on software GPUs and coarse-pointer (phone/tablet) devices.
const coarse = () => { try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } };
const software = /swiftshader|llvmpipe|software|basic render/i.test(gpuName), q = Q.get('q') === 'low' || Q.get('q') === 'high' ? Q.get('q') : null;
const lite = q ? q === 'low' : save.quality ? save.quality === 'low' : software || coarse();
const qualitySource = q ? 'url' : save.quality ? 'saved' : 'auto';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.3, 1600), mirCam = new THREE.PerspectiveCamera(46, 3.4, 0.5, 420);
scene.matrixWorldAutoUpdate = true;
const tex = buildTextures(Math.min(lite ? 4 : 16, renderer.capabilities.getMaxAnisotropy()));
buildMaterials(renderer.capabilities.getMaxAnisotropy(), lite); bakeEnvironments(renderer);
const track = new Track(scene, tex, lite), scenery = new Scenery(scene), fx = new FX(scene, lite), post = new PostFX(renderer, lite);
post.comp.uniforms.uExpo.value = STAGE.look.expo;
const HERO = { kind: 'HERO', color: 0xe9e6ff, accent: 0xff2fa0, flame: 0x2f9dff, tail: [2.7, 0.10, 0.42] };
const hero = new CarView(scene, HERO, lite), rivalViews = RIVALS.map((r) => new CarView(scene, { kind: r.kind, color: r.color, accent: r.accent, flame: r.accent, tail: tailOf(r.color) }, lite)), ghost = new CarView(scene, { kind: 'HERO', color: 0x30e0ff, accent: 0x30e0ff, ghost: true });
function tailOf(hex) { const c = new THREE.Color(hex); return [0.5 + c.r * 1.7, 0.05 + c.g * 1.4, 0.05 + c.b * 1.7]; }

const moon = lite ? null : new MoonShadow(2048);
if (moon) { for (const m of track.casters) moon.add(m, track.strDepth); for (const v of [hero, ...rivalViews]) for (const m of v.solid) moon.add(m, v.depthMat); }

// ---------- state ----------
const audio = new Audio(save.muted), hud = new Hud(), rig = new Rig(camera), inp = newInput();
const input = new Input(onKey); input.autoGas = save.autoGas;
const sim = new Sim({ onEvent: onSim });
let touchPref = Q.has('touch') ? Q.get('touch') !== '0' : save.touch, sawTouch = false, swStatus = 'pending';
let mode = 'title', auto = false, tainted = false, manual = false, hitstop = 0, slow = 0, flash = 0, palette = 0, draftVis = 0, boostVis = 0, danger = 0, last = 0, fps = 60, restartMs = 0, nan = false, frameNo = 0, resultT = 0, ghostSrc = null, isTouch = false, heroUp = 0, lastRumble = 0;
const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), gh = { s: 0, lat: 0, y: 0, slip: 0, speed: 60, latV: 0 }, F = newFrame();
const CYAN = [0.5, 2.2, 3.2], AMBER = [3.4, 1.7, 0.3], MAG = [3.3, 0.8, 3.0], HOT = [3.4, 1.35, 0.35], TCOL = [HOT, CYAN, AMBER, MAG];

function setMode(m) { mode = m; const b = document.body.classList; b.toggle('title', m === 'title'); b.toggle('play', m === 'playing'); b.toggle('paused', m === 'paused'); b.toggle('over', m === 'crashed' || m === 'finished'); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }

// One synchronous path for PLAY, R, RACE AGAIN and the debug hook.
function hardReset(attract) {
  sim.reset(attract);
  hitstop = slow = flash = draftVis = boostVis = danger = resultT = lastRumble = 0;
  delta = null; deltaT = sparkAcc = mirFlip = frameNo = 0;
  tainted = auto && !attract; palette = 0; setPalette(0);
  U.uTime.value = U.uHeroS.value = 0; U.uCS.value = sim.collapseS; U.uBaseY.value = elev(0);
  const u = post.comp.uniforms;
  u.uFlash.value = u.uT.value = u.uSpeed.value = u.uAb.value = u.uHeat.value = 0;
  u.uFlashC.value.set(1, 1, 1); u.uDim.value = 1;
  post.reset(); sinceDraw = 0; track.reset(); fx.reset(); hero.reset(); ghost.reset();
  for (const r of rivalViews) { r.reset(); r.root.visible = true; }
  hero.root.visible = true; ghost.root.visible = false;
  rig.reset();
  if (attract) rig.orbit(sim.p, 0, 0, true); else rig.chase(sim.p, 0, 0);
  hud.reset(sim); input.clear();
  ghostSrc = rec.best(STAGE.id) && rec.ghost(STAGE.id) ? rec.ghost(STAGE.id) : parGhost().data;
  audio.reset(attract); audio.pause(false);
}
function startGame() {
  const t0 = performance.now();
  audio.unlock(); hardReset(false); setMode('playing'); audio.go(); hud.toast('GO', 'Outrun the collapse', null, true);
  restartMs = performance.now() - t0;
}
function toTitle() { hardReset(true); setMode('title'); titleInfo(); }
function pause(on) { if (on && mode === 'playing') { setMode('paused'); audio.pause(true); opts(); } else if (!on && mode === 'paused') { setMode('playing'); audio.pause(false); input.clear(); } }
function opts() {
  $('#optGas').textContent = `Auto gas: ${input.autoGas ? 'on' : 'off'}`; $('#optMute').textContent = `Sound: ${audio.muted ? 'off' : 'on'}`;
  for (const id of ['#optTouch', '#tTouch']) $(id).textContent = `Touch controls: ${isTouch ? 'on' : 'off'}`;
  for (const id of ['#optQuality', '#tQuality']) { const b = $(id); b.textContent = `Quality: ${lite ? 'Low' : 'High'}`; b.title = `Switch to ${lite ? 'High' : 'Low'} quality (reloads the game)`; }
}
function touchToggle() { touchPref = save.touch = !isTouch; persist(); input.clear(); resize(); opts(); if (mode === 'playing') hud.toast(`Touch controls ${isTouch ? 'on' : 'off'}`, '', '#cfc6ea'); }
// lite is baked into textures, materials and passes at construction, so a switch reloads with the choice in the URL and in storage.
function qualityToggle() {
  const v = lite ? 'high' : 'low'; save.quality = v; persist();
  try { const u = new URL(location.href); u.searchParams.set('q', v); location.replace(u.href); } catch (e) { location.reload(); }
}
function mute() { audio.setMuted(!audio.muted); save.muted = audio.muted; persist(); opts(); if (mode === 'playing') hud.toast(audio.muted ? 'Sound off' : 'Sound on', '', '#cfc6ea'); }
function gasToggle() { input.autoGas = save.autoGas = !input.autoGas; persist(); opts(); if (mode === 'playing') hud.toast(`Auto gas ${input.autoGas ? 'on' : 'off'}`, '', '#cfc6ea'); }
function titleInfo() { const b = rec.best(STAGE.id); $('#bestLine').textContent = b ? `Best ${fmt(b)}. Your ghost is waiting.` : `Beat the holo ghost: ${fmt(parGhost().time)}`; stageCards(); }

// ---------- stages ----------
// Switching rebuilds the layout-dependent meshes (track, scenery), re-bakes the sky lighting and resets the
// attract run, so the live title camera shows the new arena immediately. Materials are reused; old geometry,
// entity textures and environment maps are released.
let stageMs = 0, lockedT = 0;
function loadStage(id) {
  const t0 = performance.now();
  setStage(id); applyLook(STAGE.look); bakeEnvironments(renderer); post.comp.uniforms.uExpo.value = STAGE.look.expo;
  if (moon) { const old = new Set(track.casters); moon.casters = moon.casters.filter((k) => !old.has(k.mesh)); }
  track.build(); scenery.build();
  if (moon) for (const m of track.casters) moon.add(m, track.strDepth);
  RU = track.uRoad;
  stageMs = performance.now() - t0;
}
function selectStage(id) {
  if (!stageById(id) || mode !== 'title') return false;
  if (!isUnlocked(id)) { lockedT = performance.now(); const c = document.querySelector(`#stages [data-stage="${id}"]`); if (c) { c.classList.remove('nope'); void c.offsetWidth; c.classList.add('nope'); } return false; }
  if (id !== STAGE.id) { loadStage(id); save.stage = id; persist(); }
  hardReset(true); titleInfo(); return true;
}
function stageCards() {
  const box = $('#stages'); if (!box) return;
  if (!box.children.length) for (const st of STAGES) {
    const b = document.createElement('button'); b.className = 'stg'; b.dataset.stage = st.id; b.style.setProperty('--sc', st.look.ui);
    b.innerHTML = '<b></b><span class="nm"></span><span class="stg-tag"></span><span class="bt"></span>';
    b.querySelector('b').textContent = st.n; b.querySelector('.nm').textContent = st.name; b.querySelector('.stg-tag').textContent = st.tag;
    b.addEventListener('click', () => { audio.unlock(); selectStage(st.id); });
    box.append(b);
  }
  for (const b of box.children) {
    const id = b.dataset.stage, open = isUnlocked(id), best = rec.best(id), sc = rec.score(id);
    b.classList.toggle('locked', !open); b.classList.toggle('on', id === STAGE.id);
    b.setAttribute('aria-pressed', id === STAGE.id ? 'true' : 'false'); b.setAttribute('aria-label', `Stage ${stageById(id).n}: ${stageById(id).name}${open ? '' : ' (locked)'}`);
    b.querySelector('.bt').textContent = !open ? 'LOCKED' : best ? `${fmt(best)} \u00b7 ${sc.toLocaleString('en-US')}` : 'No record';
    b.title = open ? `${stageById(id).name}: ${stageById(id).blurb}` : 'Finish the previous stage to unlock';
  }
}
const nextStage = () => STAGES[STAGE_IDS.indexOf(STAGE.id) + 1] || null;
function goNextStage() { const n = nextStage(); if (!n || !isUnlocked(n.id)) return; toTitle(); if (selectStage(n.id)) startGame(); }
function onKey(c) {
  audio.unlock();
  if (c === 'KeyM') return mute();
  if (mode === 'title') { if (c === 'Enter' || c === 'Space') startGame(); else if (/^Digit[1-4]$/.test(c)) selectStage(STAGE_IDS[+c[5] - 1]); return; }
  if (c === 'KeyR') return startGame();
  if (c === 'KeyG') return gasToggle();
  if (c === 'KeyP' || c === 'Escape') { if (mode === 'crashed' || mode === 'finished') { if (c === 'Escape') toTitle(); } else pause(mode === 'playing'); return; }
  if (c === 'Enter') { if (mode === 'paused') pause(false); else if (mode !== 'playing') startGame(); }
}
const click = (id, f) => $(id).addEventListener('click', () => { audio.unlock(); f(); });
click('#play', startGame); click('#again', startGame); click('#resume', () => pause(false)); click('#optRestart', startGame); click('#optTitle', toTitle); click('#toTitle', toTitle); click('#optGas', gasToggle); click('#optMute', mute); click('#pauseBtn', () => pause(true));
click('#restartBtn', startGame); click('#nextStage', goNextStage); click('#optTouch', touchToggle); click('#tTouch', touchToggle); click('#optQuality', qualityToggle); click('#tQuality', qualityToggle);
// The first real touch shows the on-screen controls even where the pointer media query says 'fine' (hybrids, some tablets).
addEventListener('touchstart', () => { if (!sawTouch) { sawTouch = true; if (touchPref === null) { resize(); opts(); } } }, { passive: true, capture: true });
document.addEventListener('visibilitychange', () => { if (document.hidden && !manual) pause(true); });

// ---------- sim events -> juice ----------
const at = (car, dx = 0, dy = 0.5) => { frame(car.s, F); return v1.set(F.px + F.rx * (car.lat + dx) + F.ux * (car.y + dy), F.py + F.ry * (car.lat + dx) + F.uy * (car.y + dy), F.pz + F.rz * (car.lat + dx) + F.uz * (car.y + dy)); };
function onSim(type, d) {
  U.uTime.value = sim.time;
  const p = sim.p, race = mode === 'playing', J = race || mode === 'title';
  if (mode === 'title' && (type === 'takedown' || type === 'sector')) { if (type === 'takedown') fx.sparks(at(d.r, 0, 0.7), d.r.s, 90, d.r.speed * 0.75, 0, HOT, 1.8); return; }
  if (!J && mode !== 'finished' && mode !== 'crashed') return;
  switch (type) {
    case 'tier': fx.sparks(at(p, 0, 0.2), p.s, 26, p.speed * 0.8, -p.driftDir, TCOL[d], 0.8); if (race) audio.tier(d); break;
    case 'driftBoost': { const col = TCOL[d.tier]; fx.ring(p.s - 1, p.lat, p.y, 5 + d.tier, 0.4, col); fx.sparks(at(p, 0, 0.3), p.s - 2, 20 + d.tier * 12, p.speed * 0.5, 0, col, 1); rig.punch += 2 + d.tier * 1.5; rig.shake(0.10 * d.tier); if (race) { audio.whoosh(0.5 + d.tier * 0.2); if (d.tier === 3 || d.combo > 1) hud.toast(d.combo > 1 ? `Drift combo x${d.combo}` : 'Perfect drift', '', ['', '#36e6ff', '#ffb52e', '#ff7ae0'][d.tier]); } break; }
    case 'boost': if (d) { rig.punch += 4; fx.ring(p.s - 2, p.lat, p.y + 0.3, 4.5, 0.35, [0.6, 1.6, 3]); if (race) audio.whoosh(0.8); } break;
    case 'draft': if (race) hud.toast('Slipstream', 'Pull out and pass', '#a8f6ff'); break;
    case 'wall': { const s = d.side; fx.sparks(at(p, s * 1.05, 0.55), p.s, Math.min(70, 16 + d.hit * 4), p.speed * 0.8, -s, HOT, 1); rig.shake(Math.min(0.6, d.hit * 0.05)); if (race) audio.crunch(Math.min(1, d.hit * 0.07)); break; }
    case 'rivalWall': fx.sparks(at(d.r, d.side, 0.5), d.r.s, 14, d.r.speed * 0.8, -d.side, HOT, 0.8); break;
    case 'shunt': fx.sparks(at(d.r, -d.side, 0.5), d.r.s, 48, p.speed * 0.9, d.side, [3.4, 2.4, 1.4], 1.2); rig.shake(0.42); hitstop = Math.max(hitstop, 0.022); if (race) { audio.crunch(0.8); hud.toast('Shunt', '', '#ffd0a0'); } break;
    case 'hit': fx.sparks(at(p, d.side, 0.5), p.s, 40, p.speed * 0.9, -d.side, HOT, 1.1); rig.shake(0.5); if (race) { audio.crunch(0.9); hud.toast(`${d.r.name} hits back`, '', '#ff9a7a'); } break;
    case 'bump': fx.sparks(at(p, 0, 0.5), p.s + 2, 12, p.speed, 0, HOT, 0.7); rig.shake(0.16); if (race) audio.crunch(0.4); break;
    case 'takedown': {
      const r = d.r; hitstop = 0.055; slow = 0.35; flash = 0.55; post.comp.uniforms.uFlashC.value.set(1.1, 0.8, 0.95); rig.shake(0.85); rig.punch -= 6;
      const c = at(r, 0, 0.7), s = Math.sign(r.lat) || 1; fx.sparks(c, r.s, 130, r.speed * 0.75, -s, [3.6, 2.5, 1.2], 1.9); fx.sparks(c, r.s, 60, r.speed * 0.6, 0, tailOf(r.color).map((x) => x * 1.6), 2); frame(r.s, F);
      fx.puff(c, 12, F.fx * 30, 5, F.fz * 30, 14, 1.9, 0.8, [1.1, 0.34, 0.06]); fx.puff(c, 3, F.fx * 40, 3, F.fz * 40, 5, 3.6, 0.22, [3, 1.8, 0.9], GLOW); fx.ring(r.s, r.lat, 0.4, 11, 0.55, [3.2, 1.4, 1.9]);
      if (race) { audio.takedown(); hud.toast('TAKEDOWN', `${r.name} ${d.why === 'RAIL' ? 'into the rail' : 'into the chasm'}, +40% boost`, null, true); } break;
    }
    case 'rivalOut': { const r = d.r; fx.sparks(at(r, 0, 0.5), r.s, 40, r.speed * 0.6, 0, HOT, 1.4); if (race && Math.abs(r.s - p.s) < 160) hud.toast(`${r.name} is gone`, d.why === 'COLLAPSE' ? 'Lost to the collapse' : 'Lost to the chasm', '#cfc6ea'); break; }
    case 'rejoin': rivalViews[d.id].reset(); fx.clearRibbon(2 + d.id * 2); fx.clearRibbon(3 + d.id * 2); if (race) hud.toast(`${d.name} is back`, 'Coming up behind you', '#ffd0a0'); break;
    case 'launch': rig.punch += 5; fx.sparks(at(p, 0, 0.1), p.s, 40, p.speed * 0.8, 0, CYAN, 1); if (race) audio.whoosh(0.7); break;
    case 'land': { const k = clamp(d.v / 14, 0.1, 1.3); hero.thump(d.v * 0.16); rig.shake(0.55 * k); if (d.v > 4) { fx.ring(p.s + 1.5, p.lat, 0, 6 + 5 * k, 0.5, [0.8, 1.9, 3]); for (const s of [-1, 1]) fx.sparks(at(p, s * 0.9, 0.12), p.s, Math.round(38 * k), p.speed * 0.85, s, HOT, 1.1); fx.puff(at(p, 0, 0.3), 6, 0, 2, 0, 9, 1.3, 0.5, [0.22, 0.24, 0.34]); } if (race) { audio.land(d.v); if (d.air > 0.5) hud.toast('AIRTIME', `${d.air.toFixed(2)}s, landing boost`, '#8ff0ff'); } break; }
    case 'rivalLand': fx.sparks(at(d, 0, 0.12), d.s, 24, d.speed * 0.8, 0, HOT, 1); break;
    case 'hole': if (Math.abs(d.s0 - p.s) < 220) { rig.shake(0.18); if (race) audio.rumbleHit(0.7); } break;
    case 'fall': rig.shake(0.6); flash = 0.3; post.comp.uniforms.uFlashC.value.set(1.4, 0.4, 0.1); fx.sparks(at(p, 0, 0), p.s, 60, p.speed * 0.6, 0, HOT, 1.4); if (race) audio.fail(); break;
    case 'crash': if (race) { audio.quiet(); audio.mode = 'title'; endRun(false); } break;
    case 'sector': if (!race) break; audio.level = Math.min(2, d.i + 1); audio.chime(d.medal); if (d.i < 2) hud.toast(SECTORS[d.i + 1].name, `${['No medal', 'Bronze', 'Silver', 'Gold'][d.medal]} in ${d.t.toFixed(2)}s`, ['#cfc6ea', '#f0a066', '#e2eaf8', '#ffd84a'][d.medal]); flash = 0.35; post.comp.uniforms.uFlashC.value.copy(U.uNeonA.value).multiplyScalar(0.3); break;
    case 'finish': if (race) { slow = 0.8; fx.ring(p.s, p.lat, 0.3, 14, 0.8, [2.6, 2.6, 3.4]); for (const s of [-1, 1]) for (let i = 0; i < 3; i++) fx.sparks(at(p, s * 8, 3 + i * 2), p.s, 60, 14, -s, [CYAN, MAG, AMBER][i], 1.8); resultT = 1.5; audio.quiet(); audio.mode = 'title'; } break;
    default:
  }
}
function endRun(win) {
  let nb = false, unlocked = null; const id = STAGE.id, next = nextStage();
  if (win && !tainted) {
    const t = +sim.finishTime.toFixed(3), sc = Math.round(sim.score);
    if (id === 'canyon') {
      if (!save.best || sim.finishTime < save.best) { nb = true; save.best = t; save.ghost = sim.rec.slice(); }
      save.medals = save.medals.map((m, i) => Math.max(m, sim.medals[i])); save.score = Math.max(save.score || 0, sc);
    } else {
      if (!save.bests[id] || sim.finishTime < save.bests[id]) { nb = true; save.bests[id] = t; save.ghosts[id] = sim.rec.slice(); }
      save.scores[id] = Math.max(save.scores[id] || 0, sc);
    }
    // crossing the finish line opens the next arena, for good
    if (next && !save.unlocked.includes(next.id)) { save.unlocked.push(next.id); unlocked = next; }
    persist();
  }
  hud.results(sim, { best: rec.best(id), score: rec.score(id) }, nb, tainted);
  const nb2 = $('#nextStage'), show = win && next && isUnlocked(next.id);
  nb2.hidden = !show; if (show) nb2.textContent = unlocked ? `UNLOCKED: STAGE ${next.n} \u25b6` : `NEXT STAGE \u25b6`;
  if (show) nb2.title = next.name;
  setMode(win ? 'finished' : 'crashed');
}
const slabAt = new THREE.Vector3();
function slabFx(e) {     // a deck chunk just let go: dust, embers, rumble
  const s = e.trig; if (Math.abs(s - rig.camS) > 330) return; const twin = e.off !== 0; if (twin && fx.random() > 0.35) return; if (!twin && e.holeCol === undefined && fx.random() > 0.6) return;
  frame(s, F); const k = LEN / 3200, l = twin ? (s < 1050 * k || s > 2130 * k && hash(s) > 0.5 ? -31 : 33) : e.holeCol !== undefined ? e.holeCol * 6 - 6 : (fx.random() - 0.5) * 16;
  slabAt.set(F.px + F.rx * l, F.py + F.ry * l - 0.6, F.pz + F.rz * l); const n = lite ? 1 : 2;
  fx.puff(slabAt, n, 0, 5, 0, 7, twin ? 3.2 : 2.6, 1.3, [0.42, 0.12, 0.035]);
  for (let i = 0; i < n * 3; i++) fx.emit(slabAt, (fx.random() - 0.5) * 14, 6 + fx.random() * 14, (fx.random() - 0.5) * 14, 0.8 + fx.random() * 1.0, 0.07 + fx.random() * 0.07, SPARK, 3.3, 0.9, 0.15);
  if (mode === 'playing' && !twin && sim.time - lastRumble > 0.12) { lastRumble = sim.time; audio.rumbleHit(0.18 + 0.4 * danger); }
}

// ---------- layout ----------
let W = 0, H = 0, scale = 1, mrect = null;
function resize() {
  W = Math.max(1, innerWidth); H = Math.max(1, innerHeight); const portrait = W < H * 0.85; isTouch = touchPref !== null ? touchPref : coarse() || portrait || sawTouch;
  document.body.classList.toggle('portrait', portrait); document.body.classList.toggle('touch', isTouch);
  // --u scales the HUD; short landscape phones get a slightly larger HUD so text stays readable.
  let u = portrait ? Math.min(W / 540, H / 900) : Math.min(W / 1280, H / 720); if (isTouch && !portrait && H < 560) u = Math.max(u, Math.min(W / 1000, H / 560));
  // --t scales the thumb controls: never smaller than the HUD and big enough to hit on a phone.
  const t = Math.max(u, Math.min(W, H) / 520), ds = document.documentElement.style; ds.setProperty('--u', u.toFixed(4) + 'px'); ds.setProperty('--t', t.toFixed(4) + 'px');
  camera.aspect = W / H; camera.updateProjectionMatrix(); applyScale();
}
function applyScale() {
  const pr = Math.min(devicePixelRatio || 1, lite ? 1.5 : 2) * scale; renderer.setPixelRatio(Math.max(pr, 1 / W, 1 / H)); renderer.setSize(W, H, false); post.setSize(renderer.domElement.width, renderer.domElement.height);
  const r = hud.e.mirror.getBoundingClientRect(); mrect = { x: r.left, y: H - r.bottom, w: r.width, h: r.height, W, H };
  mirCam.aspect = Math.max(1, r.width) / Math.max(1, r.height); mirCam.updateProjectionMatrix();
}
if (lite) scale = clamp(Math.sqrt(330000 / (innerWidth * innerHeight)), 0.36, 0.7); if (Q.get('scale')) scale = clamp(+Q.get('scale') || 1, 0.25, 2);
addEventListener('resize', resize); resize();
let perfT = 0, perfN = 0, sinceDraw = 0;
function adapt(dt) {   // drop render resolution, never gameplay, when the GPU cannot keep up
  if (manual || q || Q.get('scale') || document.hidden) return; perfT += dt; perfN++; if (perfT < 1.6) return; const f = perfN / perfT; perfT = perfN = 0;
  const min = lite ? 0.34 : 0.5; if (f >= (lite ? 22 : 46)) return;
  if (!lite && scale < 0.8 && post.tier > 0) return post.setTier(post.tier - 1);   // then shed SSR, then AO, before going softer still
  if (scale > min) { scale = Math.max(min, scale * 0.84); applyScale(); }
}

// ---------- frame ----------
function sectorBlend(s) { return smooth(SECTORS[0].s1 - 70, SECTORS[0].s1 + 60, s) + smooth(SECTORS[1].s1 - 70, SECTORS[1].s1 + 60, s); }
function ghostDelta() {   // seconds behind (+) / ahead (-) of the ghost at the same distance
  if (!ghostSrc || sim.finished || sim.p.falling) return null; const n = ghostSrc.length / 4, s = sim.p.s; let a = 0, b = n - 1; if (s < 60 || s >= ghostSrc[b * 4]) return null;
  while (b - a > 1) { const m = (a + b) >> 1; if (ghostSrc[m * 4] <= s) a = m; else b = m; } const d = ghostSrc[b * 4] - ghostSrc[a * 4] || 1; return sim.time - (a + (s - ghostSrc[a * 4]) / d) * GHOST_DT;
}
let delta = null, deltaT = 0;
let draw = true;
function cameraFinite(c) {
  return c.aspect > 0 && Number.isFinite(c.aspect) && Number.isFinite(c.fov) &&
    c.position.toArray().every(Number.isFinite) && c.quaternion.toArray().every(Number.isFinite) &&
    c.up.toArray().every(Number.isFinite) && c.matrixWorld.elements.every(Number.isFinite) &&
    c.matrixWorldInverse.elements.every(Number.isFinite) && c.projectionMatrix.elements.every(Number.isFinite) &&
    c.projectionMatrixInverse.elements.every(Number.isFinite);
}
function checkTransforms() {
  return cameraFinite(camera) && cameraFinite(mirCam) && rig.vel.toArray().every(Number.isFinite) &&
    [rig.lat, rig.dist, rig.y, rig.fov, rig.t, rig.camS, rig.roll, rig.punch, rig.trauma, rig.fallY,
      hitstop, slow, flash, draftVis, boostVis, danger, sparkAcc, fps, scale, resultT].every(Number.isFinite);
}

function tick(real) {
  if (!Number.isFinite(real) || real < 0) return;
  frameNo++; sinceDraw += real;
  const dt = mode === 'paused' ? 0 : Math.min(real, 0.25);
  // Hit-stop and slow motion use the same paused clock as the race.
  let ts = 1;
  if (hitstop > 0) { ts = 0.04; hitstop = Math.max(0, hitstop - dt); }
  else if (slow > 0) { slow = Math.max(0, slow - dt); ts = 0.45 + 0.55 * (1 - clamp(slow / 0.35, 0, 1)); }
  const sd = dt * ts;
  if (mode !== 'paused') {
    if (mode === 'title' || auto) autopilot(sim, inp); else input.read(inp, isTouch);
    sim.advance(sd, inp);
    if (!sim.isFinite()) { nan = true; return; }
    // Never reset in the middle of a physics callback with references to old cars.
    if (mode === 'title' && (sim.over || sim.p.s > LEN - 120)) hardReset(true);
    U.uTime.value = sim.time; U.uCS.value = sim.collapseS;
    if (sim.finished && mode === 'playing') { resultT -= dt; if (resultT <= 0) endRun(true); }
    track.update(sim, slabFx);
  }
  const p = sim.p;
  const gap = p.s - sim.collapseS; danger = sim.finished ? 0 : clamp(1 - (gap - 8) / 55, 0, 1);
  palette = sectorBlend(p.s); setPalette(palette); U.uHeroS.value = p.s; U.uBaseY.value = elev(p.s);
  updateCars(sd, real);
  const sh = mode === 'paused' ? 0 : danger * danger * 0.34 + (p.boosting ? 0.10 : 0) + (p.scrape ? 0.22 : 0);
  if (mode === 'title') rig.orbit(p, sd, danger * 0.15, true); else if (sim.finished) rig.orbit(p, sd, 0, false); else if (p.falling) rig.fall(p, sd, sh); else rig.chase(p, sd, sh);
  if (!checkTransforms()) { nan = true; return; }
  if (sd > 0) trails(sd);
  fx.update(sd, camera, rig.vel); scenery.update(camera);
  track.view(rig.camS, lite ? 470 : 900, mode === 'title' || sim.finished ? 420 : 40);

  // post parameters
  const u = post.comp.uniforms, k = Math.min(1, dt * 6); flash = Math.max(0, flash - dt * 2.6); u.uFlash.value = flash; u.uT.value = sim.time;
  const sv = mode === 'title' ? 0 : clamp((p.speed - 50) / 36, 0, 1) * (p.boosting ? 1 : 0.45); u.uSpeed.value += (sv - u.uSpeed.value) * k; u.uAb.value += ((p.boosting ? 1 : 0.15) + flash * 3 - u.uAb.value) * k; u.uHeat.value += (Math.max(danger, 0.12) * 2.2 - u.uHeat.value) * k; u.uDim.value = mode === 'paused' ? 0.6 : 1;
  if (draw) render();
  // HUD + audio
  if (mode === 'playing') { deltaT -= dt; if (deltaT <= 0) { deltaT = 0.12; delta = ghostDelta(); } hud.update(sim, delta); audio.update(p, danger, !p.falling && !sim.finished); }
}
let mirFlip = 0;
function render() {
  if (moon) { frame(sim.p.s + (mode === 'title' ? 0 : 22), F); moon.render(renderer, scene, F.px, F.py, F.pz); }
  const mir = mode === 'playing' && !sim.p.falling && !sim.finished;
  if (mir && (mirFlip++ % (lite ? 4 : 2) === 0)) {
    frame(sim.p.s + 1, F); const p = sim.p; mirCam.position.set(F.px + F.rx * p.lat * 0.8 + F.ux * (3.3 + p.y), F.py + F.ry * p.lat * 0.8 + F.uy * (3.3 + p.y), F.pz + F.rz * p.lat * 0.8 + F.uz * (3.3 + p.y)); frame(p.s - 40, F); mirCam.up.set(F.ux, F.uy, F.uz); mirCam.lookAt(F.px, F.py - 0.5, F.pz);
    mirCam.updateMatrixWorld();
    if (!cameraFinite(mirCam)) { nan = true; return; }
    const vis = track.chunks.map((c) => c.visible); for (const c of track.chunks) { const d = c.userData.s - p.s; c.visible = d > (lite ? -190 : -330) && d < 70; } const hv = hero.root.visible; hero.root.visible = false; fx.wind.visible = false;
    post.renderMirror(scene, mirCam); hero.root.visible = hv; track.chunks.forEach((c, i) => { c.visible = vis[i]; });
  }
  fx.wind.visible = draftVis + boostVis > 0.01; post.render(scene, camera, sinceDraw); sinceDraw = 0;
  if (mir && mrect && mrect.w > 0) post.blitMirror(mrect, danger * (0.6 + 0.4 * Math.sin(sim.time * 14)));
}

let RU = track.uRoad;
function carUniform(i, view, c, col, inten) { RU.uCarP.value[i].set(view.root.position.x, view.root.position.y, view.root.position.z, Math.max(0, c.y - rampHeight(c.s, c.lat))); RU.uCarF.value[i].set(0, 0, -1).applyQuaternion(view.root.quaternion); RU.uCarC.value[i].set(col.x, col.y, col.z, inten); }
function updateCars(dt, real) {
  const p = sim.p, t = sim.time, slope = (c) => rampPitch(c.s, c.lat);
  hero.update(p, dt, { t, accel: p.accel, steer: p.steer, ramp: slope(p), tumbleP: p.falling ? -p.fallT * 0.75 : 0, tumbleR: p.falling ? p.fallT * 0.6 * (p.lat > 0 ? -1 : 1) : 0 });
  carUniform(0, hero, p, hero.tail, (0.75 + (p.braking ? 1.2 : 0) + (p.boosting ? 0.6 : 0)) * (p.falling ? 0 : 1)); RU.uHead.value = p.falling ? 0 : 1;
  sim.rivals.forEach((r, i) => {
    const v = rivalViews[i]; v.root.visible = r.alive || r.outT < 3.4; if (!v.root.visible) { RU.uCarP.value[i + 1].set(0, -9999, 0, 0); return; }
    v.update(r, dt, { t: t + i * 7, steer: clamp(r.latV / 14, -1, 1), ramp: slope(r), tumbleR: r.alive ? 0 : r.spin * Math.sign(r.lat || 1) * -1, tumbleP: r.alive ? 0 : r.spin * 0.4, tumbleY: r.alive ? 0 : r.spin * 0.3 }); carUniform(i + 1, v, r, v.tail, r.alive ? 0.7 + (r.boosting ? 0.6 : 0) : 0);
  });
  const show = mode === 'playing' && !sim.finished && ghostSrc && sampleGhost(ghostSrc, t, gh); ghost.root.visible = !!show;
  if (show) { ghost.update(gh, dt, { t, steer: 0 }); const d = Math.hypot(gh.s - p.s, (gh.lat - p.lat) * 2); ghost.u.uFade.value = 0.15 + 0.85 * smooth(4, 14, d); }
}
let sparkAcc = 0;
function trails(dt) {
  const p = sim.p, cam = camera.position, on = (c) => (c.falling ? 0 : 1); const hi = on(p) * (0.16 + 0.30 * clamp((p.speed - 40) / 40, 0, 1) + (p.drifting ? 0.45 : 0) + (p.boosting ? 0.55 : 0));
  const hc = p.drifting && p.tier ? TCOL[p.tier] : p.boosting ? [1.5, 0.5, 2.6] : [2.7, 0.12, 0.5];
  for (const s of [0, 1]) fx.ribbon(s, hero.local(s ? 0.9 : -0.9, 0.70, 2.2, v2), hc, hi, 0.07 + (p.boosting ? 0.05 : 0) + (p.drifting ? 0.03 : 0), cam);
  sim.rivals.forEach((r, i) => { const v = rivalViews[i], k = 2 + i * 2; if (!r.alive) { fx.clearRibbon(k); fx.clearRibbon(k + 1); return; } const c = v.tail; for (const s of [0, 1]) fx.ribbon(k + s, v.local(s ? 0.9 : -0.9, 0.70, 2.2, v2), [c.x, c.y, c.z], 0.30 + (r.boosting ? 0.45 : 0) + (r.drifting ? 0.25 : 0), 0.07, cam); });
  // continuous emitters, rate-limited so slow machines don't flood the pool
  sparkAcc = Math.min(sparkAcc + dt * 60, 3);
  while (sparkAcc >= 1) {
    sparkAcc--;
    if (p.scrape) fx.sparks(at(p, p.scrape * 1.05, 0.35 + fx.random() * 0.5), p.s + 1, 5, p.speed * 0.75, -p.scrape, HOT, 0.8);
    if (p.drifting && !p.airborne) { const c = TCOL[p.tier]; for (const s of [-0.88, 0.88]) { fx.sparks(hero.local(s, 0.08, 1.5, v2), p.s, 1 + p.tier, p.speed * 0.55, -p.driftDir * 0.6, c, 0.55 + p.tier * 0.12); } if (frameNo % 2) fx.puff(hero.local(-p.driftDir * 0.9, 0.2, 1.8, v2), 1, 0, 1.2, 0, 3, 0.75, 0.55, p.tier ? c.map((x) => x * 0.045) : [0.10, 0.10, 0.13]); }
    // tyre spray off the wet road
    if (!p.airborne && p.speed > 30 && !p.falling && fx.random() < 0.55) { frame(p.s, F); fx.puff(hero.local(fx.random() < 0.5 ? -0.9 : 0.9, 0.12, 2.0, v2), 1, F.fx * p.speed * 0.6, 2.2, F.fz * p.speed * 0.6, 3, 0.55, 0.32, [0.10, 0.085, 0.13]); }
    for (const r of sim.rivals) if (r.alive && r.shuntT > 0 && !r.airborne) fx.sparks(at(r, 0, 0.1), r.s, 3, r.speed * 0.6, -Math.sign(r.latV), HOT, 0.8);
  }
  const k = Math.min(1, dt * 7); draftVis += ((p.draftOf ? 0.25 + p.draft : p.draft * 0.5) - draftVis) * k; boostVis += ((p.boosting ? 1 : 0) - boostVis) * k; if (draftVis < 0.01) draftVis = 0; if (boostVis < 0.01) boostVis = 0; fx.windAt(p, draftVis, boostVis, dt);
}

function loop(now) {
  requestAnimationFrame(loop); if (manual) { last = now; return; }
  const dt = clamp((now - last) / 1000, 0, 1); last = now; if (dt > 0 && dt < 1) fps += (1 / dt - fps) * Math.min(1, dt * 2 + 0.02); adapt(dt); tick(dt);
}

// ---------- test + capture hook ----------
window.__FR3D__ = {
  getState() {
    if (!sim.isFinite() || !checkTransforms()) nan = true;
    const p = sim.p, r2 = (x) => {
      if (!Number.isFinite(x)) { nan = true; return 0; }
      return +x.toFixed(3);
    };
    return { mode, time: r2(sim.finished ? sim.finishTime : sim.time), distance: r2(p.s), speed: r2(p.speed * 3.6), lateral: r2(p.lat), height: r2(p.y), boost: r2(p.boost), boosting: p.boosting, drifting: p.drifting, driftTier: p.tier, driftCombo: p.combo, slipstream: r2(p.draft), takedowns: sim.takedowns, sector: sim.sector + 1, sectorMedals: sim.medals.map((m) => ['none', 'bronze', 'silver', 'gold'][m]), sectorTimes: sim.sectorTimes.map(r2), collapseDist: r2(p.s - sim.collapseS), position: sim.position, airborne: p.airborne, crashed: p.falling || mode === 'crashed', finished: sim.finished, cause: sim.cause, rank: sim.rank(), score: Math.round(sim.score), maxCombo: sim.maxCombo, activeSlabsCollapsed: track.fallen, slabsTotal: track.slabTotal, liveParticles: fx.live(), fps: r2(fps), restartMs: r2(restartMs), renderScale: r2(scale), fov: r2(rig.fov), autoPilot: auto, best: rec.best(STAGE.id), stage: STAGE.id, stageName: STAGE.name, sectorName: SECTORS[sim.sector].name, length: LEN,
      slipAngle: r2(p.slip), driftCharge: r2(p.charge), comboRemaining: r2(p.comboT), scrape: p.scrape,
      burstRemaining: r2(p.burstT), hitStop: r2(hitstop), slowMotion: r2(slow), collapseSpeed: r2(sim.collapseV),
      cameraAspect: r2(camera.aspect), cameraFov: r2(camera.fov),
      liveRibbons: fx.trail.filter(t => t.n > 0).length, liveRings: fx.rings.filter(r => r.m.visible).length,
      liveSparks: fx.live(SPARK), windPhase: r2(fx.us.uPh.value), liveDebris: track.liveDebris(sim.time),
      rivals: sim.rivals.map((r) => ({ name: r.name, kind: r.kind, distance: r2(r.s), lateral: r2(r.lat), speed: r2(r.speed * 3.6), alive: r.alive, out: r.out, shunted: r.shuntT > 0, airborne: r.airborne, boosting: r.boosting, attacking: r.attackT > 0, panic: r2(r.panic), target: r2(r.targetLat) })), nanDetected: nan };
  },
  startGame, restartGame: startGame, toTitle, pause: () => pause(true), resume: () => pause(false),
  setAutoPilot(b) { auto = !!b; if (auto) tainted = true; },
  // Deterministic capture: setManual(true), then tick(1/60) per frame. Runs touched by autopilot/warp are never saved.
  setManual(b) { manual = !!b; last = performance.now(); }, tick(dt = 1 / 60, drawFrame = true) { draw = drawFrame; try { tick(dt); } finally { draw = true; } if (drawFrame) { const g = renderer.getContext(); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, new Uint8Array(4)); } },
  warp(s) { if (!Number.isFinite(s)) return; s = clamp(s, 0, LEN); tainted = true; const d = s - sim.p.s; sim.p.s = s; sim.collapseS += d; for (const r of sim.rivals) r.s += d; sim.sector = Math.min(2, sectorAt(s)); sim.p.lat = 0; rig.snap = true; },
  gpu: gpuName, lite,
  // stages: read-only progression view + the same selection path as the title cards (locks are enforced)
  stages: () => STAGES.map((st) => ({ id: st.id, n: st.n, name: st.name, unlocked: isUnlocked(st.id), best: rec.best(st.id), score: rec.score(st.id), active: st.id === STAGE.id })),
  memory: () => { let meshes = 0; scene.traverse((o) => { if (o.isMesh) meshes++; }); const m = renderer.info.memory; return { geometries: m.geometries, textures: m.textures, meshes, programs: renderer.info.programs ? renderer.info.programs.length : 0 }; },
  selectStage, stage: () => ({ id: STAGE.id, name: STAGE.name, length: LEN, sectors: SECTORS.map((x) => x.name), loadMs: +stageMs.toFixed(1), unlockAll, lockedAt: lockedT }),
  display: () => ({ touch: isTouch, coarse: coarse(), touchPref, portrait: document.body.classList.contains('portrait'), lite, quality: lite ? 'low' : 'high', qualitySource, pixelRatio: +renderer.getPixelRatio().toFixed(3), canvas: [renderer.domElement.width, renderer.domElement.height], renderScale: +scale.toFixed(3), postTier: post.tier, shadows: !!moon, sw: swStatus }),
};

// ---------- PWA ----------
// Offline cache for the installed / top-level game only. itch.io and other hosts embed the game in a sandboxed
// iframe, where registration is skipped. Every failure path is silent: the game never depends on the worker.
function registerSW() {
  try {
    let framed = true; try { framed = window.self !== window.top; } catch (e) { /* cross-origin parent: framed */ }
    if (framed) { swStatus = 'skipped-iframe'; return; }
    if (!window.isSecureContext || !/^https?:$/.test(location.protocol)) { swStatus = 'skipped-insecure'; return; }
    const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
    if (!sw || typeof sw.register !== 'function') { swStatus = 'skipped-unsupported'; return; }
    swStatus = 'registering';
    sw.register('sw.js', { scope: './' }).then(() => { swStatus = 'registered'; }, () => { swStatus = 'blocked'; });
  } catch (e) { swStatus = 'blocked'; }
}
if (document.readyState === 'complete') registerSW(); else addEventListener('load', registerSW, { once: true });
hardReset(true); titleInfo(); opts(); setMode('title'); requestAnimationFrame((t) => { last = t; loop(t); });
