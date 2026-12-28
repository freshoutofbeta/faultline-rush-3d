// Stage / arena definitions. Pure data, no THREE and no DOM: trackdata.js rebuilds the road from
// `layout`, physics.js / rivals.js read `tune`, and shaders.js / scenery.js / track.js / main.js read `look`.
// Stage 1 (canyon) carries the exact original layout and tuning, so every baseline test is unchanged.

// Partial-collapse generator: one column every `step` metres, kept clear of ramps, landings and the finish.
function holes(len, gaps, step, from, pattern) {
  const out = []; let k = 0;
  for (let s = from; s < len - 150; s += step) {
    const s0 = Math.round(s / 8) * 8;
    if (gaps.some((g) => s0 + 24 > g.s0 - 16 - 56 && s0 < g.s1 + 40)) continue;
    out.push({ s0, s1: s0 + 24, col: pattern[k++ % pattern.length] });
  }
  return out;
}

const CANYON_GAPS = [
  { s0: 704, s1: 736, lat: 0, hw: 5.2, h: 2.3 },
  { s0: 1016, s1: 1048, lat: 3, hw: 4.6, h: 2.3 },
  { s0: 1680, s1: 1720, lat: -3, hw: 4.6, h: 2.6 },
  { s0: 2664, s1: 2704, lat: 3, hw: 4.6, h: 2.6 },
  { s0: 3128, s1: 3168, lat: 0, hw: 6, h: 2.9 },
];
const NEON_GAPS = [
  { s0: 784, s1: 816, lat: 0, hw: 5.2, h: 2.3 },
  { s0: 1136, s1: 1168, lat: 3, hw: 4.6, h: 2.3 },
  { s0: 1528, s1: 1560, lat: -3, hw: 4.6, h: 2.4 },
  { s0: 2280, s1: 2312, lat: 3, hw: 4.6, h: 2.5 },
  { s0: 3128, s1: 3168, lat: 0, hw: 6, h: 2.9 },
];
const GLACIER_GAPS = [
  { s0: 560, s1: 592, lat: 0, hw: 5.2, h: 2.3 },
  { s0: 992, s1: 1024, lat: 3, hw: 4.6, h: 2.4 },
  { s0: 1440, s1: 1480, lat: -3, hw: 4.6, h: 2.6 },
  { s0: 2288, s1: 2328, lat: 0, hw: 5.2, h: 2.6 },
  { s0: 2736, s1: 2776, lat: 3, hw: 4.6, h: 2.7 },
  { s0: 3528, s1: 3568, lat: 0, hw: 6, h: 2.9 },
];
const CALDERA_GAPS = [
  { s0: 600, s1: 632, lat: 0, hw: 5.2, h: 2.3 },
  { s0: 848, s1: 880, lat: -3, hw: 4.6, h: 2.3 },
  { s0: 1120, s1: 1152, lat: 3, hw: 4.6, h: 2.4 },
  { s0: 1632, s1: 1664, lat: 0, hw: 5.2, h: 2.5 },
  { s0: 2160, s1: 2192, lat: -3, hw: 4.6, h: 2.5 },
  { s0: 2680, s1: 2720, lat: 3, hw: 4.6, h: 2.7 },
  { s0: 3328, s1: 3368, lat: 0, hw: 6, h: 2.9 },
];

// Palettes are linear HDR, one per sector (fog A/B, sky zenith, chasm glow, rail neon A/B, fog density, crack base).
export const STAGES = [
  {
    id: 'canyon', n: 1, name: 'Faultline Canyon', tag: 'Red-rock sunset', blurb: 'Sun-baked mesas, collapsing bridges',
    layout: {
      len: 3200,
      sectors: [['MESA RUN', 1056], ['RED ROCK GORGE', 2120], ['FAULTLINE CORE']],
      turns: [[180, 390, 45], [430, 665, -62], [770, 945, 42], [1130, 1330, 42], [1385, 1650, -82], [1775, 1970, 46],
        [2170, 2335, -60], [2405, 2640, 76], [2730, 2960, -66], [2985, 3105, 24]],
      gaps: CANYON_GAPS,
      holes: [[536, 2], [856, 0], [1208, 0], [1448, 2], [1568, 0], [1864, 1], [2048, 2], [2240, 0], [2456, 2], [2560, 0], [2792, 1], [2888, 2], [3032, 0]].map(([s0, col]) => ({ s0, s1: s0 + 24, col })),
      elev: [11, 150, 0, 4, 61, 1.3],
    },
    tune: { grip: 1, slide: 1, vBonus: 0, rivalPace: 0, wave: [52, 55.5, 58.5], waveMax: [92, 76, 62],
      medals: [[15.6, 17.4, 20.5], [15.6, 16.9, 19.5], [15.8, 17.1, 19.8]] },
    look: {
      day: 0.7, skyline: 0, holos: 0, ice: 0, gantry: 'sector', city: 'mesa', expo: 0.74, envI: 1.0,
      sun: [0.35, 0.16, -1], key: [0.42, 0.34, -1], keyCol: [3.2, 1.75, 0.85],
      road: [0.17, 0.085, 0.055], wet: 0.0, rock: [0.36, 0.12, 0.06], rock2: [0.62, 0.30, 0.13], floor: [0.10, 0.035, 0.015],
      ui: '#ff8a3d',
      palettes: [
        { fogA: [0.58, 0.25, 0.10], fogB: [0.32, 0.15, 0.15], sky: [0.07, 0.09, 0.24], chasm: [1.4, 0.40, 0.08], nA: [3.0, 1.35, 0.25], nB: [2.6, 0.55, 0.20], fog: 0.0026, crack: 0.0 },
        { fogA: [0.64, 0.23, 0.08], fogB: [0.36, 0.13, 0.12], sky: [0.065, 0.07, 0.21], chasm: [1.5, 0.38, 0.06], nA: [3.2, 1.10, 0.18], nB: [2.8, 0.45, 0.25], fog: 0.0028, crack: 0.05 },
        { fogA: [0.56, 0.17, 0.06], fogB: [0.33, 0.09, 0.11], sky: [0.05, 0.04, 0.15], chasm: [1.7, 0.36, 0.04], nA: [3.3, 0.80, 0.10], nB: [2.9, 0.30, 0.30], fog: 0.0032, crack: 0.14 },
      ],
    },
  },
  {
    id: 'neon', n: 2, name: 'Midnight Neon Overpass', tag: 'Wet night highway', blurb: 'Tight chicanes under a neon skyline',
    layout: {
      len: 3200,
      sectors: [['NEON OVERPASS', 1064], ['CHROME CHICANES', 2128], ['MIDNIGHT SPIRE']],
      turns: [[150, 250, 34], [270, 380, -50], [470, 600, 56], [620, 740, -62], [850, 960, 40], [980, 1090, -46],
        [1200, 1330, 62], [1350, 1480, -72], [1600, 1700, 42], [1720, 1830, -54], [1940, 2060, 60], [2080, 2210, -66],
        [2360, 2460, 44], [2480, 2600, -52], [2700, 2830, 66], [2850, 2980, -60], [3020, 3090, 18]],
      gaps: NEON_GAPS,
      holes: holes(3200, NEON_GAPS, 168, 448, [2, 0, 1, 0, 2, 1]),
      elev: [6, 120, 0, 3, 47, 0.5],
    },
    tune: { grip: 1.06, slide: 1, vBonus: 1.5, rivalPace: 1.8, wave: [52.8, 56.3, 59.3], waveMax: [90, 74, 60],
      medals: [[14.9, 16.6, 19.5], [13.3, 14.9, 17.5], [13.2, 14.7, 17.3]] },
    look: {
      day: 0, skyline: 1, holos: 1, ice: 0, gantry: 'portal', city: 'towers', expo: 1.0, envI: 1.25,
      sun: [0.25, 0.2, -1], key: [0.25, 0.6, -1], keyCol: [1.0, 0.95, 1.9],
      road: [0.030, 0.030, 0.042], wet: 1.0, rock: [0.05, 0.04, 0.06], rock2: [0.12, 0.09, 0.12], floor: [0.012, 0.008, 0.03],
      ui: '#ff3df0',
      palettes: [
        { fogA: [0.16, 0.02, 0.26], fogB: [0.02, 0.08, 0.26], sky: [0.004, 0.003, 0.035], chasm: [0.55, 0.08, 0.80], nA: [3.0, 0.10, 2.2], nB: [0.05, 2.0, 3.2], fog: 0.0040, crack: 0.0 },
        { fogA: [0.04, 0.12, 0.26], fogB: [0.20, 0.02, 0.24], sky: [0.003, 0.006, 0.04], chasm: [0.30, 0.10, 0.95], nA: [0.10, 2.6, 3.0], nB: [3.1, 0.15, 2.4], fog: 0.0038, crack: 0.03 },
        { fogA: [0.22, 0.02, 0.20], fogB: [0.05, 0.04, 0.30], sky: [0.008, 0.002, 0.03], chasm: [0.85, 0.10, 0.60], nA: [3.3, 0.20, 1.6], nB: [0.6, 0.8, 3.4], fog: 0.0042, crack: 0.08 },
      ],
    },
  },
  {
    id: 'glacier', n: 3, name: 'Glacier Rift', tag: 'Alpine ice canyon', blurb: 'Sweeping high-speed curves on frost',
    layout: {
      len: 3600,
      sectors: [['FROST SHELF', 1200], ['CREVASSE SWEEP', 2400], ['RIFT ICEFALL']],
      turns: [[200, 520, 70], [620, 950, -85], [1060, 1400, 60], [1500, 1850, -75], [1960, 2250, 66], [2360, 2700, -80],
        [2800, 3100, 55], [3150, 3420, -36]],
      gaps: GLACIER_GAPS,
      holes: holes(3600, GLACIER_GAPS, 200, 400, [0, 2, 1, 2, 0, 1]),
      elev: [16, 210, 0, 5, 83, 2.0],
    },
    tune: { grip: 0.72, slide: 1.3, vBonus: 3, rivalPace: 3.2, wave: [53.8, 57.4, 60.6], waveMax: [94, 78, 64],
      medals: [[16.8, 18.7, 22.0], [15.8, 17.7, 20.8], [16.1, 17.9, 21.1]] },
    look: {
      day: 1, skyline: 0, holos: 0, ice: 1, gantry: 'viaduct', city: 'ice', expo: 0.62, envI: 0.9,
      sun: [-0.45, 0.42, -1], key: [-0.45, 0.62, -1], keyCol: [2.4, 2.5, 2.7],
      road: [0.30, 0.40, 0.50], wet: 0.65, rock: [0.55, 0.66, 0.78], rock2: [0.92, 0.96, 1.0], floor: [0.05, 0.11, 0.18],
      ui: '#7fe8ff',
      palettes: [
        { fogA: [0.62, 0.78, 0.95], fogB: [0.48, 0.62, 0.86], sky: [0.10, 0.26, 0.70], chasm: [0.25, 0.75, 1.30], nA: [0.40, 1.80, 2.80], nB: [1.6, 2.2, 2.8], fog: 0.0030, crack: 0.0 },
        { fogA: [0.55, 0.74, 0.92], fogB: [0.42, 0.56, 0.84], sky: [0.08, 0.22, 0.64], chasm: [0.20, 0.70, 1.40], nA: [0.30, 1.60, 3.00], nB: [1.2, 2.0, 3.0], fog: 0.0033, crack: 0.04 },
        { fogA: [0.50, 0.66, 0.90], fogB: [0.40, 0.48, 0.80], sky: [0.06, 0.18, 0.58], chasm: [0.30, 0.60, 1.60], nA: [0.50, 1.40, 3.20], nB: [1.8, 1.8, 3.2], fog: 0.0037, crack: 0.10 },
      ],
    },
  },
  {
    id: 'caldera', n: 4, name: 'Volcanic Caldera', tag: 'Molten endgame', blurb: 'Obsidian road over a lava sea',
    layout: {
      len: 3400,
      sectors: [['ASH FIELDS', 1096], ['MAGMA BRIDGES', 2248], ['CALDERA HEART']],
      turns: [[160, 330, 50], [380, 560, -58], [660, 820, 48], [900, 1080, -66], [1180, 1340, 52], [1420, 1600, -72],
        [1700, 1860, 56], [1940, 2120, -60], [2220, 2380, 64], [2460, 2640, -70], [2740, 2900, 50], [2980, 3160, -54], [3200, 3290, 22]],
      gaps: CALDERA_GAPS,
      holes: holes(3400, CALDERA_GAPS, 128, 384, [2, 0, 1, 2, 0, 0, 2, 1]),
      elev: [13, 130, 1.0, 6, 53, 0.7],
    },
    tune: { grip: 0.95, slide: 1.1, vBonus: 2, rivalPace: 4.5, wave: [53.6, 57.2, 60.6], waveMax: [84, 70, 58],
      medals: [[15.5, 17.3, 20.4], [14.8, 16.5, 19.4], [14.3, 16.0, 18.8]] },
    look: {
      day: 0.08, skyline: 0, holos: 0, ice: 0, gantry: 'ring', city: 'basalt', expo: 1.0, envI: 1.15,
      sun: [0.1, 0.12, -1], key: [0.1, 0.5, -1], keyCol: [2.2, 0.75, 0.30],
      road: [0.018, 0.016, 0.020], wet: 0.25, rock: [0.045, 0.035, 0.035], rock2: [0.10, 0.06, 0.05], floor: [0.06, 0.015, 0.005],
      ui: '#ff5a1f',
      palettes: [
        { fogA: [0.15, 0.035, 0.018], fogB: [0.06, 0.03, 0.035], sky: [0.018, 0.006, 0.006], chasm: [2.2, 0.50, 0.05], nA: [3.4, 0.9, 0.08], nB: [3.0, 0.35, 0.05], fog: 0.0044, crack: 0.14 },
        { fogA: [0.17, 0.03, 0.012], fogB: [0.08, 0.025, 0.04], sky: [0.022, 0.005, 0.005], chasm: [2.5, 0.50, 0.04], nA: [3.5, 0.7, 0.05], nB: [3.2, 0.25, 0.10], fog: 0.0048, crack: 0.22 },
        { fogA: [0.20, 0.03, 0.01], fogB: [0.10, 0.02, 0.03], sky: [0.028, 0.004, 0.003], chasm: [2.9, 0.45, 0.03], nA: [3.6, 0.5, 0.04], nB: [3.4, 0.2, 0.08], fog: 0.0052, crack: 0.32 },
      ],
    },
  },
];
export const STAGE_IDS = STAGES.map((s) => s.id);
export const stageById = (id) => STAGES.find((s) => s.id === id) || null;
export const stageIndex = (id) => Math.max(0, STAGE_IDS.indexOf(id));
