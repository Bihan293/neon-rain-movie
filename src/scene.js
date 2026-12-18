import * as THREE from 'three';

/* ========================================================================== */
/* 1. CONFIG                                                                  */
/* ========================================================================== */

const query = new URLSearchParams(window.location.search);
const RENDER_MODE = query.get('render') === '1';

function readNumber(name, fallback, min, max, integer = false) {
  const raw = query.get(name);
  if (raw === null || raw.trim() === '') return fallback;
  let value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  if (integer) value = Math.round(value);
  return Math.min(max, Math.max(min, value));
}

function even(value) {
  return Math.max(2, Math.round(value / 2) * 2);
}

const CONFIG = Object.freeze({
  width: even(readNumber('width', 1080, 240, 2160, true)),
  height: even(readNumber('height', 1920, 480, 3840, true)),
  fps: readNumber('fps', 30, 1, 60, true),
  durationSec: readNumber('duration', 15, 1, 120, false),
  title: 'NEON RAIN',
});

window.CONFIG = CONFIG;
window.__SCENE_READY__ = false;
window.__SCENE_ERROR__ = null;
window.__GL_INFO__ = null;

document.body.classList.toggle('render', RENDER_MODE);

const canvas = document.getElementById('movie-canvas');
const hint = document.getElementById('hint');
const errorBox = document.getElementById('error');

/* ========================================================================== */
/* 2. DETERMINISTIC HELPERS                                                   */
/* ========================================================================== */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x51a7c0de);
const rr = (min, max) => min + (max - min) * rng();
const ri = (min, max) => Math.floor(rr(min, max + 1));
const pick = (items) => items[Math.floor(rng() * items.length)];
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const easeInOut = (t) => t * t * (3 - 2 * t);

function neonFlicker(t, phase) {
  const a = Math.sin(t * 19.7 + phase);
  const b = Math.sin(t * 7.1 + phase * 1.7);
  return a * b > 0.78 ? 0.26 : 1;
}

/* ========================================================================== */
/* 3. CANVAS TEXTURE FACTORY                                                  */
/* ========================================================================== */

function makeCanvas(width, height) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas context is not available.');
  return { c, ctx };
}

function makeTexture(c, { srgb = true, repeat = false } = {}) {
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.anisotropy = 4;
  if (repeat) {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
  } else {
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
  }
  return texture;
}

function makeGlowTexture() {
  const size = 128;
  const { c, ctx } = makeCanvas(size, size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0.0, 'rgba(255,255,255,1)');
  g.addColorStop(0.16, 'rgba(255,255,255,0.78)');
  g.addColorStop(0.42, 'rgba(255,255,255,0.22)');
  g.addColorStop(0.72, 'rgba(255,255,255,0.045)');
  g.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return makeTexture(c, { srgb: true });
}

function makeSkyTexture() {
  const { c, ctx } = makeCanvas(2048, 1024);

  const base = ctx.createLinearGradient(0, 0, 0, 1024);
  base.addColorStop(0.0, '#010208');
  base.addColorStop(0.24, '#030616');
  base.addColorStop(0.48, '#080b24');
  base.addColorStop(0.64, '#150d31');
  base.addColorStop(0.75, '#361439');
  base.addColorStop(0.82, '#180b22');
  base.addColorStop(1.0, '#020309');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 2048, 1024);

  ctx.globalCompositeOperation = 'lighter';

  const nebulae = [
    { x: 420, y: 600, r: 430, color: 'rgba(255, 42, 150, 0.16)' },
    { x: 1500, y: 520, r: 500, color: 'rgba(48, 176, 255, 0.13)' },
    { x: 1040, y: 710, r: 620, color: 'rgba(135, 62, 255, 0.12)' },
    { x: 250, y: 300, r: 320, color: 'rgba(58, 120, 255, 0.08)' },
  ];

  for (const n of nebulae) {
    const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r);
    g.addColorStop(0, n.color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(n.x - n.r, n.y - n.r, n.r * 2, n.r * 2);
  }

  for (let i = 0; i < 1200; i += 1) {
    const x = rr(0, 2048);
    const y = rr(0, 760);
    const radius = rr(0.35, 1.8);
    const alpha = rr(0.15, 0.9) * (1 - y / 980);
    const tint = rng();
    ctx.fillStyle =
      tint < 0.68
        ? `rgba(220,238,255,${alpha})`
        : tint < 0.86
          ? `rgba(255,214,232,${alpha})`
          : `rgba(168,220,255,${alpha})`;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = 0; i < 26; i += 1) {
    const x = rr(0, 2048);
    const y = rr(0, 520);
    const a = rr(0.35, 0.95);
    ctx.strokeStyle = `rgba(220,240,255,${a})`;
    ctx.lineWidth = rr(0.6, 1.4);
    ctx.beginPath();
    ctx.moveTo(x - 4, y);
    ctx.lineTo(x + 4, y);
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y + 4);
    ctx.stroke();
  }

  const horizon = ctx.createLinearGradient(0, 640, 0, 880);
  horizon.addColorStop(0, 'rgba(255,74,180,0)');
  horizon.addColorStop(0.55, 'rgba(255,74,180,0.08)');
  horizon.addColorStop(1, 'rgba(255,116,90,0)');
  ctx.fillStyle = horizon;
  ctx.fillRect(0, 640, 2048, 240);

  ctx.globalCompositeOperation = 'source-over';

  const cloud = ctx.createLinearGradient(0, 560, 0, 760);
  cloud.addColorStop(0, 'rgba(6,8,20,0)');
  cloud.addColorStop(0.5, 'rgba(8,9,22,0.45)');
  cloud.addColorStop(1, 'rgba(2,3,9,0)');
  ctx.fillStyle = cloud;
  ctx.fillRect(0, 560, 2048, 200);

  return makeTexture(c, { srgb: true });
}

function makeWindowTexture(variant) {
  const { c, ctx } = makeCanvas(256, 512);

  const bg = ctx.createLinearGradient(0, 0, 0, 512);
  bg.addColorStop(0, '#070a12');
  bg.addColorStop(0.5, '#05070e');
  bg.addColorStop(1, '#03050a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 512);

  ctx.strokeStyle = 'rgba(25, 34, 58, 0.55)';
  ctx.lineWidth = 2;
  for (let y = 0; y < 512; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
  for (let x = 0; x < 256; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 512);
    ctx.stroke();
  }

  const columns = 8;
  const rows = 20;
  const cellW = 256 / columns;
  const cellH = 512 / rows;
  const palette = [
    '#ffd8a3',
    '#ffb36b',
    '#9fe8ff',
    '#69c8ff',
    '#ff7ac8',
    '#ff4f9e',
    '#b9ffdd',
    '#e8e4ff',
  ];

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      const x = col * cellW;
      const y = row * cellH;
      const lit = rng() < 0.38 + (variant % 3) * 0.025;

      ctx.fillStyle = 'rgba(4, 6, 12, 0.92)';
      ctx.fillRect(x + cellW * 0.16, y + cellH * 0.16, cellW * 0.64, cellH * 0.5);

      if (lit) {
        const color = pick(palette);
        ctx.save();
        ctx.globalAlpha = rr(0.32, 0.95);
        ctx.shadowColor = color;
        ctx.shadowBlur = rr(3, 10);
        ctx.fillStyle = color;
        ctx.fillRect(x + cellW * 0.22, y + cellH * 0.2, cellW * 0.5, cellH * 0.4);
        ctx.restore();

        if (rng() < 0.18) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
          ctx.fillRect(x + cellW * 0.3, y + cellH * 0.28, cellW * 0.14, cellH * 0.1);
        }
      } else if (rng() < 0.1) {
        ctx.fillStyle = 'rgba(35, 52, 92, 0.35)';
        ctx.fillRect(x + cellW * 0.22, y + cellH * 0.2, cellW * 0.5, cellH * 0.4);
      }
    }
  }

  for (let i = 0; i < 1400; i += 1) {
    ctx.fillStyle = `rgba(180, 205, 255, ${rr(0.008, 0.035)})`;
    ctx.fillRect(rr(0, 256), rr(0, 512), 1, 1);
  }

  return makeTexture(c, { srgb: true, repeat: true });
}

function makeRoadTexture() {
  const { c, ctx } = makeCanvas(512, 1024);

  ctx.fillStyle = '#06070c';
  ctx.fillRect(0, 0, 512, 1024);

  for (let i = 0; i < 4200; i += 1) {
    const v = rr(0, 1);
    ctx.fillStyle =
      v < 0.5 ? `rgba(255,255,255,${rr(0.008, 0.03)})` : `rgba(0,0,0,${rr(0.04, 0.15)})`;
    ctx.fillRect(rr(0, 512), rr(0, 1024), rr(1, 3), rr(1, 3));
  }

  ctx.globalCompositeOperation = 'lighter';

  const streakColors = [
    'rgba(62, 232, 255, 0.15)',
    'rgba(255, 56, 172, 0.13)',
    'rgba(255, 170, 74, 0.09)',
    'rgba(120, 110, 255, 0.1)',
  ];

  for (let i = 0; i < 46; i += 1) {
    const x = rr(24, 488);
    const w = rr(4, 24);
    const y = rr(0, 1024);
    const h = rr(40, 240);
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    const color = pick(streakColors);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.35, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
  }

  ctx.globalCompositeOperation = 'source-over';

  ctx.fillStyle = 'rgba(40, 238, 255, 0.3)';
  ctx.fillRect(20, 0, 3, 1024);
  ctx.fillStyle = 'rgba(255, 56, 172, 0.26)';
  ctx.fillRect(489, 0, 3, 1024);

  ctx.fillStyle = 'rgba(255, 204, 92, 0.32)';
  for (let y = 20; y < 1024; y += 120) {
    ctx.fillRect(253, y, 6, 62);
  }

  ctx.fillStyle = 'rgba(230, 240, 255, 0.16)';
  for (let y = 10; y < 1024; y += 42) {
    ctx.fillRect(74, y, 26, 15);
    ctx.fillRect(412, y, 26, 15);
  }

  return makeTexture(c, { srgb: true, repeat: true });
}

function makePuddleTexture() {
  const { c, ctx } = makeCanvas(256, 256);
  const g = ctx.createRadialGradient(128, 128, 8, 128, 128, 128);
  g.addColorStop(0, 'rgba(255,255,255,0.92)');
  g.addColorStop(0.32, 'rgba(255,255,255,0.5)');
  g.addColorStop(0.66, 'rgba(255,255,255,0.13)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return makeTexture(c, { srgb: true });
}

function makeTrailTexture() {
  const { c, ctx } = makeCanvas(64, 256);
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.08)');
  g.addColorStop(0.78, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0.95)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 256);

  const side = ctx.createLinearGradient(0, 0, 64, 0);
  side.addColorStop(0, 'rgba(0,0,0,0)');
  side.addColorStop(0.5, 'rgba(255,255,255,0.8)');
  side.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = side;
  ctx.fillRect(0, 0, 64, 256);
  ctx.globalCompositeOperation = 'source-over';

  return makeTexture(c, { srgb: true });
}

function makeHoloTexture() {
  const { c, ctx } = makeCanvas(256, 512);
  ctx.clearRect(0, 0, 256, 512);

  ctx.fillStyle = 'rgba(4, 18, 30, 0.18)';
  ctx.fillRect(0, 0, 256, 512);

  ctx.strokeStyle = 'rgba(74, 239, 255, 0.65)';
  ctx.lineWidth = 3;
  ctx.strokeRect(5, 5, 246, 502);

  ctx.font = '700 34px ui-monospace, monospace';
  ctx.fillStyle = 'rgba(142, 250, 255, 0.95)';
  ctx.fillText('NEON//NET', 20, 54);
  ctx.font = '500 16px ui-monospace, monospace';
  ctx.fillStyle = 'rgba(142, 250, 255, 0.7)';
  ctx.fillText('NODE 07 / 2086', 20, 82);

  for (let y = 100; y < 480; y += 12) {
    ctx.fillStyle = `rgba(74, 239, 255, ${rr(0.05, 0.2)})`;
    ctx.fillRect(18, y, 220, 1);
  }

  ctx.font = '600 22px ui-monospace, monospace';
  for (let i = 0; i < 16; i += 1) {
    const x = 20 + (i % 2) * 112;
    const y = 128 + Math.floor(i / 2) * 42;
    ctx.fillStyle = `rgba(74, 239, 255, ${rr(0.18, 0.6)})`;
    ctx.fillText(pick(['0x7F', 'A9:2C', 'SYNC', 'LOAD', '88%', 'NULL', 'OK', 'RUN']), x, y);
  }

  ctx.strokeStyle = 'rgba(255, 79, 200, 0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(20, 300);
  ctx.lineTo(236, 300);
  ctx.stroke();

  ctx.font = '700 42px ui-monospace, monospace';
  ctx.fillStyle = 'rgba(255, 79, 200, 0.85)';
  ctx.fillText('DATA', 20, 350);
  ctx.font = '500 18px ui-monospace, monospace';
  ctx.fillStyle = 'rgba(255, 79, 200, 0.6)';
  ctx.fillText('STREAM / ENCRYPTED', 20, 378);

  for (let i = 0; i < 18; i += 1) {
    ctx.fillStyle = `rgba(142, 250, 255, ${rr(0.1, 0.4)})`;
    ctx.fillRect(20, 400 + i * 5, rr(40, 210), 2);
  }

  const texture = makeTexture(c, { srgb: true, repeat: true });
  return texture;
}

function makeMoonTexture() {
  const { c, ctx } = makeCanvas(512, 512);
  const glow = ctx.createRadialGradient(256, 256, 50, 256, 256, 256);
  glow.addColorStop(0, 'rgba(255, 238, 215, 0.5)');
  glow.addColorStop(0.35, 'rgba(255, 220, 190, 0.15)');
  glow.addColorStop(1, 'rgba(255, 200, 160, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 512, 512);

  ctx.save();
  ctx.shadowColor = 'rgba(255, 224, 190, 0.9)';
  ctx.shadowBlur = 42;
  ctx.fillStyle = '#ffe9ce';
  ctx.beginPath();
  ctx.arc(256, 256, 78, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const surface = ctx.createRadialGradient(228, 226, 8, 256, 256, 82);
  surface.addColorStop(0, 'rgba(255, 252, 240, 1)');
  surface.addColorStop(0.7, 'rgba(255, 226, 195, 1)');
  surface.addColorStop(1, 'rgba(235, 190, 160, 1)');
  ctx.fillStyle = surface;
  ctx.beginPath();
  ctx.arc(256, 256, 72, 0, Math.PI * 2);
  ctx.fill();

  for (let i = 0; i < 22; i += 1) {
    const a = rr(0, Math.PI * 2);
    const d = rr(4, 58);
    const r = rr(2, 11);
    ctx.fillStyle = `rgba(184, 142, 116, ${rr(0.08, 0.28)})`;
    ctx.beginPath();
    ctx.arc(256 + Math.cos(a) * d, 256 + Math.sin(a) * d, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return makeTexture(c, { srgb: true });
}

function makeSignTexture(text, color, fontScale = 1) {
  const { c, ctx } = makeCanvas(1024, 256);

  ctx.clearRect(0, 0, 1024, 256);

  ctx.fillStyle = 'rgba(4, 6, 14, 0.78)';
  ctx.fillRect(10, 10, 1004, 236);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 7;
  ctx.shadowColor = color;
  ctx.shadowBlur = 26;
  ctx.strokeRect(18, 18, 988, 220);
  ctx.restore();

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let fontSize = Math.round(158 * fontScale);
  ctx.font = `900 ${fontSize}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
  while (ctx.measureText(text).width > 850 && fontSize > 46) {
    fontSize -= 4;
    ctx.font = `900 ${fontSize}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
  }
  ctx.shadowColor = color;
  ctx.shadowBlur = 44;
  ctx.fillStyle = color;
  ctx.fillText(text, 512, 134);
  ctx.shadowBlur = 12;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.fillText(text, 512, 134);
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  for (let i = 0; i < 8; i += 1) {
    const y = 36 + i * 25;
    ctx.beginPath();
    ctx.moveTo(32, y);
    ctx.lineTo(32 + rr(18, 90), y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(992 - rr(18, 90), y);
    ctx.lineTo(992, y);
    ctx.stroke();
  }
  ctx.restore();

  return makeTexture(c, { srgb: true });
}

function makeSubtitleTexture(text) {
  const { c, ctx } = makeCanvas(1024, 128);
  ctx.clearRect(0, 0, 1024, 128);

  ctx.fillStyle = 'rgba(3, 5, 12, 0.9)';
  ctx.fillRect(28, 16, 968, 96);
  ctx.strokeStyle = 'rgba(95, 233, 255, 0.5)';
  ctx.lineWidth = 2;
  ctx.strokeRect(28, 16, 968, 96);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let fontSize = 34;
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  while (ctx.measureText(text).width > 900 && fontSize > 12) {
    fontSize -= 1;
    ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  }
  ctx.shadowColor = 'rgba(95, 233, 255, 0.9)';
  ctx.shadowBlur = 18;
  ctx.fillStyle = 'rgba(205, 240, 255, 0.98)';
  ctx.fillText(text, 512, 66);
  return makeTexture(c, { srgb: true });
}

function makeTitleTexture(text, colorA, colorB) {
  const { c, ctx } = makeCanvas(1024, 256);
  ctx.clearRect(0, 0, 1024, 256);

  ctx.fillStyle = 'rgba(3, 5, 13, 0.86)';
  ctx.fillRect(8, 8, 1008, 240);

  ctx.save();
  ctx.strokeStyle = colorA;
  ctx.lineWidth = 7;
  ctx.shadowColor = colorA;
  ctx.shadowBlur = 26;
  ctx.strokeRect(16, 16, 992, 224);
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = colorB;
  ctx.lineWidth = 3;
  ctx.shadowColor = colorB;
  ctx.shadowBlur = 16;
  ctx.strokeRect(28, 28, 968, 200);
  ctx.restore();

  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) words.push('NEON RAIN');

  let fontSize = 164;
  const setFont = () => {
    ctx.font = `900 ${fontSize}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
  };
  setFont();

  let spaceWidth = ctx.measureText(' ').width;
  let widths = words.map((word) => ctx.measureText(word).width);
  let totalWidth = widths.reduce((sum, width) => sum + width, 0) + spaceWidth * (words.length - 1);

  while (totalWidth > 860 && fontSize > 48) {
    fontSize -= 4;
    setFont();
    spaceWidth = ctx.measureText(' ').width;
    widths = words.map((word) => ctx.measureText(word).width);
    totalWidth = widths.reduce((sum, width) => sum + width, 0) + spaceWidth * (words.length - 1);
  }

  const colors = words.length === 1 ? [colorA] : [colorA, colorB];
  let cursorX = 512 - totalWidth / 2;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  words.forEach((word, index) => {
    const color = colors[index % colors.length];
    const x = cursorX;

    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 46;
    ctx.fillStyle = color;
    ctx.fillText(word, x, 134);
    ctx.shadowBlur = 12;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.fillText(word, x, 134);
    ctx.restore();

    cursorX += widths[index] + spaceWidth;
  });

  ctx.save();
  ctx.globalAlpha = 0.65;
  for (let i = 0; i < 8; i += 1) {
    const y = 46 + i * 23;
    ctx.strokeStyle = colorA;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(38, y);
    ctx.lineTo(38 + rr(10, 40), y);
    ctx.stroke();
    ctx.strokeStyle = colorB;
    ctx.beginPath();
    ctx.moveTo(986 - rr(10, 40), y);
    ctx.lineTo(986, y);
    ctx.stroke();
  }
  ctx.restore();

  return makeTexture(c, { srgb: true });
}

/* ========================================================================== */
/* 4. RENDERER / SCENE / CAMERA                                               */
/* ========================================================================== */

let renderer;
let scene;
let camera;
let overlayScene;
let overlayCamera;
let overlayUniforms;
let glowTexture;
let puddleTexture;
let trailTexture;
let holoTexture;
let moonTexture;

const animated = {
  signs: [],
  signGlows: [],
  beacons: [],
  bulbs: [],
  lampGlows: [],
  puddles: [],
  holo: [],
  cars: [],
  rain: null,
  steam: null,
  focalSign: null,
  focalGlow: null,
  subtitle: null,
  shootingStar: null,
};

function createRenderer() {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    preserveDrawingBuffer: true,
    alpha: false,
    powerPreference: 'high-performance',
  });

  renderer.setPixelRatio(1);
  renderer.setSize(CONFIG.width, CONFIG.height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.28;
  renderer.shadowMap.enabled = false;
  renderer.setClearColor(0x03040a, 1);

  const gl = renderer.getContext();
  if (!gl) throw new Error('WebGL context was not created by THREE.WebGLRenderer.');

  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  window.__GL_INFO__ = {
    version: gl.getParameter(gl.VERSION),
    vendor: gl.getParameter(gl.VENDOR),
    renderer: debugInfo
      ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER),
    webgl2: Boolean(renderer.capabilities.isWebGL2),
    antialias: Boolean(gl.getContextAttributes() && gl.getContextAttributes().antialias),
  };

  gl.canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    window.__SCENE_ERROR__ = 'WebGL context lost. The renderer cannot continue.';
  });
}

function createScene() {
  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x070a18, 0.0082);

  camera = new THREE.PerspectiveCamera(55, CONFIG.width / CONFIG.height, 0.08, 500);
  camera.position.set(0, 1.6, 24);

  overlayScene = new THREE.Scene();
  overlayCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  overlayUniforms = {
    uTime: { value: 0 },
    uResolution: { value: new THREE.Vector2(CONFIG.width, CONFIG.height) },
    uFade: { value: 0.9 },
  };

  const overlayMaterial = new THREE.ShaderMaterial({
    uniforms: overlayUniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform vec2 uResolution;
      uniform float uFade;

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        vec2 centered = vUv - 0.5;
        float d = length(centered * vec2(1.0, 1.22));
        float vignette = smoothstep(0.27, 0.82, d);
        float grain = hash(vUv * uResolution + vec2(uTime * 61.0, uTime * 37.0)) - 0.5;
        float scanline = sin(vUv.y * uResolution.y * 1.35) * 0.005;
        float alpha = vignette * 0.62 + grain * 0.045 + scanline + uFade;
        gl_FragColor = vec4(0.0, 0.0, 0.0, clamp(alpha, 0.0, 1.0));
      }
    `,
  });

  const overlayMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), overlayMaterial);
  overlayMesh.frustumCulled = false;
  overlayScene.add(overlayMesh);
}

function createSky() {
  const skyTexture = makeSkyTexture();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(300, 48, 32),
    new THREE.MeshBasicMaterial({
      map: skyTexture,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    }),
  );
  sky.rotation.y = Math.PI * 0.35;
  sky.renderOrder = -10;
  scene.add(sky);

  moonTexture = makeMoonTexture();
  const moonMaterial = new THREE.SpriteMaterial({
    map: moonTexture,
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  const moon = new THREE.Sprite(moonMaterial);
  moon.position.set(30, 58, -165);
  moon.scale.set(24, 24, 1);
  scene.add(moon);

  const glowMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0xffd8b8,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  const moonGlow = new THREE.Sprite(glowMaterial);
  moonGlow.position.copy(moon.position);
  moonGlow.position.z += 1;
  moonGlow.scale.set(78, 78, 1);
  scene.add(moonGlow);

  const star = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xd8f3ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      fog: false,
      rotation: -0.34,
    }),
  );
  star.scale.set(17, 0.5, 1);
  star.position.set(-30, 62, -120);
  star.visible = false;
  scene.add(star);
  animated.shootingStar = star;
}

/* ========================================================================== */
/* 5. CITY                                                                    */
/* ========================================================================== */

function addBuilding({ x, z, width, depth, height, textureIndex, tint = 0xffffff }) {
  const geometry = new THREE.BoxGeometry(width, height, depth);
  const uv = geometry.attributes.uv;
  const ux = Math.max(0.7, width / 7);
  const uy = Math.max(0.7, height / 14);
  for (let i = 0; i < uv.count; i += 1) {
    uv.setXY(i, uv.getX(i) * ux, uv.getY(i) * uy);
  }
  uv.needsUpdate = true;

  const material = new THREE.MeshBasicMaterial({
    map: buildingTextures[textureIndex % buildingTextures.length],
    color: tint,
    fog: true,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, height / 2, z);
  scene.add(mesh);

  const cap = new THREE.Mesh(
    new THREE.BoxGeometry(width + 0.28, 0.28, depth + 0.28),
    new THREE.MeshBasicMaterial({ color: 0x090c16, fog: true }),
  );
  cap.position.set(x, height + 0.14, z);
  scene.add(cap);

  if (height > 21 && rng() < 0.68) {
    const antennaHeight = rr(2.5, 8);
    const antenna = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, antennaHeight, 0.1),
      new THREE.MeshBasicMaterial({ color: 0x101626, fog: true }),
    );
    antenna.position.set(
      x + rr(-width * 0.28, width * 0.28),
      height + antennaHeight / 2,
      z + rr(-depth * 0.28, depth * 0.28),
    );
    scene.add(antenna);

    if (rng() < 0.62) {
      const beaconMaterial = new THREE.SpriteMaterial({
        map: glowTexture,
        color: 0xff2b3d,
        transparent: true,
        opacity: 0.2,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: true,
      });
      const beacon = new THREE.Sprite(beaconMaterial);
      beacon.position.set(antenna.position.x, height + antennaHeight + 0.15, antenna.position.z);
      beacon.scale.set(0.9, 0.9, 1);
      scene.add(beacon);
      animated.beacons.push({ sprite: beacon, phase: rr(0, Math.PI * 2) });
    }
  }

  return mesh;
}

const buildingTextures = [];
const buildingTints = [0xffffff, 0xd7e8ff, 0xffd9ea, 0xd8fff6, 0xece2ff, 0xc6d8ff];
const nearSlots = [];

function createCity() {
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(420, 420),
    new THREE.MeshBasicMaterial({ color: 0x03040a, fog: true }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.04, -50);
  scene.add(ground);

  const roadTexture = makeRoadTexture();
  roadTexture.repeat.set(1, 5);
  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 220),
    new THREE.MeshBasicMaterial({ map: roadTexture, color: 0xffffff, fog: true }),
  );
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, 0, -40);
  scene.add(road);

  const sidewalkMaterial = new THREE.MeshBasicMaterial({ color: 0x090b13, fog: true });
  for (const side of [-1, 1]) {
    const sidewalk = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.18, 220), sidewalkMaterial);
    sidewalk.position.set(side * 9.6, 0.09, -40);
    scene.add(sidewalk);

    const edgeMaterial = new THREE.MeshBasicMaterial({
      color: side < 0 ? 0x38e8ff : 0xff3aa8,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.045, 220), edgeMaterial);
    edge.position.set(side * 8.08, 0.05, -40);
    scene.add(edge);
  }

  for (let i = 0; i < 6; i += 1) {
    const stripe = new THREE.Mesh(
      new THREE.PlaneGeometry(0.38, 7.5),
      new THREE.MeshBasicMaterial({
        color: 0xd7ecff,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        fog: true,
      }),
    );
    stripe.rotation.x = -Math.PI / 2;
    stripe.position.set(-6.4 + i * 2.55, 0.022, 12.5);
    scene.add(stripe);
  }

  for (let i = 0; i < 6; i += 1) {
    const puddleMaterial = new THREE.MeshBasicMaterial({
      map: puddleTexture,
      color: pick([0x39e6ff, 0xff3fa4, 0xffb35a, 0x7e8cff]),
      transparent: true,
      opacity: 0.32,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });
    const puddle = new THREE.Mesh(new THREE.PlaneGeometry(rr(2.2, 4.6), rr(0.7, 1.5)), puddleMaterial);
    puddle.rotation.x = -Math.PI / 2;
    puddle.position.set(rr(-5.8, 5.8), 0.026, 18 - i * 12 + rr(-2, 2));
    scene.add(puddle);
    animated.puddles.push({
      material: puddleMaterial,
      base: puddleMaterial.opacity,
      phase: rr(0, Math.PI * 2),
    });
  }

  for (const side of [-1, 1]) {
    for (let row = 0; row < 7; row += 1) {
      const z = 16 - row * 14.5;
      const w = rr(6, 11);
      const d = rr(6, 12);
      const h = rr(10, 40) * (row === 0 ? 1.16 : 1);
      const x = side * (11 + w / 2 + rr(0, 0.7));
      addBuilding({
        x,
        z: z - d / 2,
        width: w,
        depth: d,
        height: h,
        textureIndex: ri(0, 5),
        tint: pick(buildingTints),
      });
      nearSlots.push({ side, front: z, centerX: x, width: w, height: h });

      if (rng() < 0.72) {
        const w2 = rr(7, 14);
        const d2 = rr(6, 12);
        const h2 = rr(13, 46);
        const x2 = side * (23 + w2 / 2 + rr(0, 5));
        addBuilding({
          x: x2,
          z: z - d / 2 + rr(-3, 3),
          width: w2,
          depth: d2,
          height: h2,
          textureIndex: ri(0, 5),
          tint: pick(buildingTints),
        });
      }
    }
  }

  for (let i = 0; i < 64; i += 1) {
    const x = rr(-92, 92);
    const z = rr(-155, 28);
    if (Math.abs(x) < 14 && z > -58) continue;
    if (Math.abs(x) < 17 && z > -55 && z < -27) continue;
    addBuilding({
      x,
      z,
      width: rr(5, 13),
      depth: rr(5, 13),
      height: rr(10, 56),
      textureIndex: ri(0, 5),
      tint: pick(buildingTints),
    });
  }

  createFocalBuilding();
  createStreetProps();
  createSigns();
}

function createFocalBuilding() {
  const x = 0;
  const z = -42;
  const width = 22;
  const depth = 12;
  const height = 12;

  addBuilding({
    x,
    z,
    width,
    depth,
    height,
    textureIndex: 1,
    tint: 0xffffff,
  });

  const roofDeck = new THREE.Mesh(
    new THREE.BoxGeometry(width + 0.5, 0.35, depth + 0.5),
    new THREE.MeshBasicMaterial({ color: 0x080b14, fog: true }),
  );
  roofDeck.position.set(x, height + 0.3, z);
  scene.add(roofDeck);

  for (const side of [-1, 1]) {
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, height * 0.94, 0.1),
      new THREE.MeshBasicMaterial({
        color: side < 0 ? 0x3beaff : 0xff3aa8,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: true,
      }),
    );
    strip.position.set(side * (width / 2 - 0.3), height * 0.47, z + depth / 2 + 0.07);
    scene.add(strip);
  }

  const signTexture = makeTitleTexture(CONFIG.title, '#5fe9ff', '#ff3aa8');
  const signMaterial = new THREE.MeshBasicMaterial({
    map: signTexture,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    fog: false,
    toneMapped: true,
  });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 2.5), signMaterial);
  sign.position.set(0, 14.2, z + depth / 2 + 0.14);
  scene.add(sign);
  animated.focalSign = { material: signMaterial, base: 0.98 };

  const glowMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0x58eaff,
    transparent: true,
    opacity: 0.26,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  const glow = new THREE.Sprite(glowMaterial);
  glow.position.set(0, 14.2, z + depth / 2 + 0.3);
  glow.scale.set(19, 8, 1);
  scene.add(glow);
  animated.focalGlow = { sprite: glow, base: 0.26, phase: 1.7 };

  const supportMaterial = new THREE.MeshBasicMaterial({ color: 0x101524, fog: true });
  for (const sx of [-3.6, 3.6]) {
    const support = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.15, 0.18), supportMaterial);
    support.position.set(sx, 12.55, z + depth / 2 + 0.08);
    scene.add(support);
  }

  const subtitleTexture = makeSubtitleTexture('A   P R O C E D U R A L   T H R E E . J S   F I L M');
  const subtitleMaterial = new THREE.MeshBasicMaterial({
    map: subtitleTexture,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const subtitle = new THREE.Mesh(new THREE.PlaneGeometry(9.4, 1.18), subtitleMaterial);
  subtitle.position.set(0, 10.9, z + depth / 2 + 0.13);
  scene.add(subtitle);
  animated.subtitle = { material: subtitleMaterial, base: 0.94 };

  const roofLight = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xff3aa8,
      transparent: true,
      opacity: 0.18,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    }),
  );
  roofLight.position.set(0, 12.2, z + depth / 2 + 0.2);
  roofLight.scale.set(15, 2.5, 1);
  scene.add(roofLight);
}

function createStreetProps() {
  const poleMaterial = new THREE.MeshBasicMaterial({ color: 0x0b0e18, fog: true });
  const lampPositions = [
    [-9, 14],
    [9, 6],
    [-9, -3],
    [9, -12],
    [-9, -21],
    [9, -30],
    [-9, -39],
  ];

  for (let i = 0; i < lampPositions.length; i += 1) {
    const [x, z] = lampPositions[i];
    const side = Math.sign(x);
    const group = new THREE.Group();

    const pole = new THREE.Mesh(new THREE.BoxGeometry(0.12, 4.8, 0.12), poleMaterial);
    pole.position.y = 2.4;
    group.add(pole);

    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.1, 0.1), poleMaterial);
    arm.position.set(-side * 0.6, 4.75, 0);
    group.add(arm);

    const lampMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xffb066,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });
    const lamp = new THREE.Sprite(lampMaterial);
    lamp.position.set(-side * 1.15, 4.7, 0);
    lamp.scale.set(2.4, 2.4, 1);
    group.add(lamp);
    animated.lampGlows.push({ material: lampMaterial, phase: rr(0, Math.PI * 2) });

    const poolMaterial = new THREE.MeshBasicMaterial({
      map: puddleTexture,
      color: 0xffa45e,
      transparent: true,
      opacity: 0.11,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(5.5, 5.5), poolMaterial);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(-side * 1.15, 0.03, 0);
    group.add(pool);

    group.position.set(x, 0, z);
    scene.add(group);
  }

  const cableMaterial = new THREE.LineBasicMaterial({
    color: 0x05070d,
    transparent: true,
    opacity: 0.9,
    fog: true,
  });
  const cableZs = [9, -7, -24, -40];
  for (const z of cableZs) {
    const y = rr(8.4, 10.2);
    const points = [];
    for (let i = 0; i <= 20; i += 1) {
      const t = i / 20;
      const x = lerp(-11.2, 11.2, t);
      const sag = Math.sin(t * Math.PI) * rr(0.5, 1.1);
      points.push(new THREE.Vector3(x, y - sag, z));
    }
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    scene.add(new THREE.Line(geometry, cableMaterial));

    for (const bx of [-4.2, 0, 4.2]) {
      const bulbMaterial = new THREE.SpriteMaterial({
        map: glowTexture,
        color: 0xffc477,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: true,
      });
      const bulb = new THREE.Sprite(bulbMaterial);
      bulb.position.set(bx, y - Math.sin(((bx + 11.2) / 22.4) * Math.PI) * 0.8 - 0.08, z + 0.02);
      bulb.scale.set(0.75, 0.75, 1);
      scene.add(bulb);
      animated.bulbs.push({ material: bulbMaterial, phase: rr(0, Math.PI * 2) });
    }
  }

  const ventMaterial = new THREE.MeshBasicMaterial({ color: 0x080b12, fog: true });
  const steamPositions = [];
  for (let i = 0; i < 12; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = side * rr(8.4, 9.3);
    const z = rr(-46, 18);
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.22, 0.8), ventMaterial);
    vent.position.set(x, 0.11, z);
    scene.add(vent);

    for (let j = 0; j < 12; j += 1) {
      steamPositions.push({
        x: x + rr(-0.35, 0.35),
        y: 0.2,
        z: z + rr(-0.35, 0.35),
        phase: rng(),
        speed: rr(0.045, 0.11),
        size: rr(0.7, 1.6),
      });
    }
  }

  const steamGeometry = new THREE.BufferGeometry();
  const steamPos = new Float32Array(steamPositions.length * 3);
  const steamPhase = new Float32Array(steamPositions.length);
  const steamSpeed = new Float32Array(steamPositions.length);
  const steamSize = new Float32Array(steamPositions.length);
  steamPositions.forEach((p, i) => {
    steamPos[i * 3] = p.x;
    steamPos[i * 3 + 1] = p.y;
    steamPos[i * 3 + 2] = p.z;
    steamPhase[i] = p.phase;
    steamSpeed[i] = p.speed;
    steamSize[i] = p.size;
  });
  steamGeometry.setAttribute('position', new THREE.BufferAttribute(steamPos, 3));
  steamGeometry.setAttribute('aPhase', new THREE.BufferAttribute(steamPhase, 1));
  steamGeometry.setAttribute('aSpeed', new THREE.BufferAttribute(steamSpeed, 1));
  steamGeometry.setAttribute('aSize', new THREE.BufferAttribute(steamSize, 1));

  const steamMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0x6fc8ff) },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute float aPhase;
      attribute float aSpeed;
      attribute float aSize;
      varying float vAlpha;

      void main() {
        vec3 p = position;
        float life = fract(uTime * aSpeed + aPhase);
        p.y += life * 7.5;
        p.x += sin((uTime * 0.7 + aPhase * 11.0)) * 1.5 * life;
        p.z += cos((uTime * 0.5 + aPhase * 8.0)) * 0.9 * life;
        vAlpha = sin(life * 3.14159265) * (1.0 - life * 0.45);

        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = clamp(aSize * (680.0 / max(1.0, -mv.z)), 1.0, 90.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uColor;
      varying float vAlpha;

      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.02, d) * vAlpha * 0.2;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });

  const steam = new THREE.Points(steamGeometry, steamMaterial);
  steam.frustumCulled = false;
  scene.add(steam);
  animated.steam = { material: steamMaterial };
}

function addNeonSign({ text, color, x, y, z, width }) {
  const height = width * 0.27;
  const texture = makeSignTexture(text, color, text.length > 6 ? 0.88 : 1);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity: 0.95,
    side: THREE.DoubleSide,
    depthWrite: false,
    fog: true,
    toneMapped: true,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.position.set(x, y, z);
  scene.add(mesh);

  const glowMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    color,
    transparent: true,
    opacity: 0.2,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    fog: true,
  });
  const glow = new THREE.Sprite(glowMaterial);
  glow.position.set(x, y, z + 0.18);
  glow.scale.set(width * 1.65, height * 4.2, 1);
  scene.add(glow);

  animated.signs.push({
    material,
    base: 0.95,
    phase: rr(0, Math.PI * 2),
    flickers: rng() < 0.55,
  });
  animated.signGlows.push({
    material: glowMaterial,
    base: 0.2,
    phase: rr(0, Math.PI * 2),
  });
}

function createSigns() {
  const signData = [
    { text: 'RAMEN', color: '#ff3d9a' },
    { text: 'CYBER', color: '#45edff' },
    { text: 'HOTEL', color: '#ffb347' },
    { text: '24H', color: '#9dff5a' },
    { text: 'OPEN', color: '#ff5a5a' },
    { text: 'DATA', color: '#7d8cff' },
    { text: 'BAR', color: '#ff4fd8' },
    { text: 'NIGHT', color: '#54e6ff' },
    { text: 'TAXI', color: '#ffd35a' },
  ];

  const slots = nearSlots.filter((slot) => slot.height > 12.5);
  if (slots.length === 0) return;

  const used = new Set();
  for (let i = 0; i < signData.length; i += 1) {
    const index = (i * 3 + 1) % slots.length;
    used.add(index);
    const slot = slots[index];
    const data = signData[i];
    const width = Math.min(6.2, Math.max(3.8, slot.width * 0.74));
    const x = slot.centerX;
    const y = rr(3.8, Math.min(9.4, slot.height - 1.2));
    const z = slot.front + 0.16;
    addNeonSign({ text: data.text, color: data.color, x, y, z, width });
  }

  const free = slots.map((_, index) => index).filter((index) => !used.has(index));
  const extraIndex = free[0] ?? 0;
  const extra2Index = free[1] ?? Math.min(slots.length - 1, 1);
  const extra = slots[extraIndex];
  addNeonSign({
    text: 'SUSHI',
    color: '#ff7a5c',
    x: extra.centerX,
    y: Math.min(11.2, extra.height - 1),
    z: extra.front + 0.16,
    width: Math.min(5.2, extra.width * 0.7),
  });
  const extra2 = slots[extra2Index];
  addNeonSign({
    text: 'VOID',
    color: '#8b7dff',
    x: extra2.centerX,
    y: Math.min(11.8, extra2.height - 1),
    z: extra2.front + 0.16,
    width: Math.min(4.8, extra2.width * 0.7),
  });
}

function createHolograms() {
  const holoMaterialA = new THREE.MeshBasicMaterial({
    map: holoTexture,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
    toneMapped: false,
  });
  const holoA = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 8.4), holoMaterialA);
  holoA.position.set(-7.4, 14.5, -1.5);
  holoA.rotation.y = 0.16;
  scene.add(holoA);
  animated.holo.push({
    texture: holoTexture,
    material: holoMaterialA,
    base: 0.5,
    phase: 0.4,
  });

  const holoTextureB = holoTexture.clone();
  holoTextureB.needsUpdate = true;
  holoTextureB.wrapS = THREE.RepeatWrapping;
  holoTextureB.wrapT = THREE.RepeatWrapping;
  const holoMaterialB = holoMaterialA.clone();
  holoMaterialB.map = holoTextureB;
  holoMaterialB.opacity = 0.4;
  const holoB = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 6.2), holoMaterialB);
  holoB.position.set(8.1, 18.2, -28.4);
  holoB.rotation.y = -0.2;
  scene.add(holoB);
  animated.holo.push({
    texture: holoTextureB,
    material: holoMaterialB,
    base: 0.4,
    phase: 2.1,
  });
}

/* ========================================================================== */
/* 6. FLYING CARS                                                             */
/* ========================================================================== */

function createCars() {
  const configs = [
    { rx: 43, rz: 35, cz: -28, y: 27, speed: 0.105, phase: 0.3, color: 0x62eaff },
    { rx: 50, rz: 42, cz: -34, y: 35, speed: -0.078, phase: 2.4, color: 0xff5bd2 },
    { rx: 30, rz: 58, cz: -50, y: 22, speed: 0.14, phase: 4.2, color: 0xffc46b },
    { straight: true, y: 18, z: -12, speed: 9, offset: 32, color: 0x9c8cff },
  ];

  for (const cfg of configs) {
    const group = new THREE.Group();

    const bodyMaterial = new THREE.MeshBasicMaterial({ color: 0x0a0e18, fog: true });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.26, 1.65), bodyMaterial);
    group.add(body);

    const canopyMaterial = new THREE.MeshBasicMaterial({
      color: cfg.color,
      transparent: true,
      opacity: 0.55,
      fog: true,
    });
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.2, 0.72), canopyMaterial);
    canopy.position.set(0, 0.2, 0.08);
    group.add(canopy);

    const wing = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.05, 0.35), bodyMaterial);
    wing.position.set(0, -0.02, -0.58);
    group.add(wing);

    const stripMaterial = new THREE.MeshBasicMaterial({
      color: cfg.color,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });
    for (const sx of [-0.37, 0.37]) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.035, 1.15), stripMaterial);
      strip.position.set(sx, 0.0, 0.1);
      group.add(strip);
    }

    const engineMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      color: cfg.color,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });
    for (const ex of [-0.23, 0.23]) {
      const engine = new THREE.Sprite(engineMaterial.clone());
      engine.position.set(ex, 0.0, -0.9);
      engine.scale.set(0.85, 0.85, 1);
      group.add(engine);
    }

    const trailMaterial = new THREE.MeshBasicMaterial({
      map: trailTexture,
      color: cfg.color,
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    const trail = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 3.1), trailMaterial);
    trail.rotation.x = -Math.PI / 2;
    trail.position.set(0, -0.02, -2.2);
    group.add(trail);

    const beaconMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xff2d45,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });
    const beacon = new THREE.Sprite(beaconMaterial);
    beacon.position.set(0, 0.3, -0.15);
    beacon.scale.set(0.38, 0.38, 1);
    group.add(beacon);

    scene.add(group);
    animated.cars.push({
      group,
      config: cfg,
      beaconMaterial,
      trailMaterial,
      engineMaterials: group.children
        .filter((child) => child.isSprite && child.material !== beaconMaterial)
        .map((child) => child.material),
    });
  }
}

/* ========================================================================== */
/* 7. RAIN                                                                    */
/* ========================================================================== */

function createRain() {
  const count = 1700;
  const areaX = 46;
  const areaZMin = -82;
  const areaZMax = 34;
  const top = 56;

  const positions = new Float32Array(count * 6);
  const data = [];

  for (let i = 0; i < count; i += 1) {
    data.push({
      x: rr(-areaX, areaX),
      z: rr(areaZMin, areaZMax),
      offset: rr(0, top),
      speed: rr(22, 39),
      length: rr(0.35, 1.15),
      phase: rr(0, Math.PI * 2),
    });
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

  const material = new THREE.LineBasicMaterial({
    color: 0xa9d8ff,
    transparent: true,
    opacity: 0.36,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: true,
  });

  const rain = new THREE.LineSegments(geometry, material);
  rain.frustumCulled = false;
  scene.add(rain);

  animated.rain = { geometry, data, top, positions };
}

function updateRain(t) {
  const rain = animated.rain;
  if (!rain) return;

  const { data, top, positions, geometry } = rain;
  for (let i = 0; i < data.length; i += 1) {
    const drop = data[i];
    const fall = (t * drop.speed + drop.offset) % top;
    const headY = top - fall;
    const tailY = Math.min(top + 0.01, headY + drop.length);
    const sway = Math.sin(t * 0.75 + drop.phase) * 0.22;
    const x = drop.x + sway;
    const z = drop.z;

    const j = i * 6;
    positions[j] = x;
    positions[j + 1] = headY;
    positions[j + 2] = z;
    positions[j + 3] = x + 0.055;
    positions[j + 4] = tailY;
    positions[j + 5] = z + 0.018;
  }

  geometry.attributes.position.needsUpdate = true;
}

/* ========================================================================== */
/* 8. CAMERA + ANIMATION                                                      */
/* ========================================================================== */

const cameraTarget = new THREE.Vector3();
const carLookAt = new THREE.Vector3();

function updateCamera(t) {
  const duration = CONFIG.durationSec;
  const cut1 = duration / 3;
  const cut2 = (duration * 2) / 3;

  const shakeX = (Math.sin(t * 13.1) + Math.sin(t * 7.7 + 1.3)) * 0.011;
  const shakeY = (Math.sin(t * 11.3 + 0.7) + Math.sin(t * 5.9 + 2.1)) * 0.008;

  let roll = 0;

  if (t < cut1) {
    const u = easeInOut(clamp01(t / cut1));
    camera.position.set(
      Math.sin(u * 1.4) * 0.5 + shakeX,
      1.55 + u * 1.15 + shakeY,
      24 - u * 6.2,
    );
    cameraTarget.set(
      Math.sin(u * 0.9) * 1.1 + shakeX * 2,
      9.4 + u * 2.7,
      -32,
    );
    camera.fov = 58 - u * 3;
    roll = Math.sin(t * 3.1) * 0.0022;
  } else if (t < cut2) {
    const u = easeInOut(clamp01((t - cut1) / (cut2 - cut1)));
    const angle = -1.15 + u * 1.5;
    const radiusX = 52;
    const radiusZ = 46;
    camera.position.set(
      Math.sin(angle) * radiusX + shakeX * 1.8,
      64 - u * 4,
      -25 + Math.cos(angle) * radiusZ + shakeY * 1.8,
    );
    cameraTarget.set(0, 18.5, -25);
    camera.fov = 50 + Math.sin(u * Math.PI) * 2;
    roll = -0.026 + u * 0.05 + Math.sin(t * 2.1) * 0.0015;
  } else {
    const u = easeInOut(clamp01((t - cut2) / Math.max(0.001, duration - cut2)));
    camera.position.set(
      4.6 - u * 2.8 + shakeX,
      4.9 + u * 1.9 + shakeY,
      -4 - u * 8,
    );
    cameraTarget.set(
      Math.sin(t * 0.8) * 0.05,
      13.2 + Math.sin(t * 0.9) * 0.04,
      -36,
    );
    camera.fov = 48 - u * 4;
    roll = 0.004 + Math.sin(t * 2.3) * 0.0018;
  }

  camera.lookAt(cameraTarget);
  camera.rotateZ(roll);
  camera.updateProjectionMatrix();
}

function updateSigns(t) {
  for (const sign of animated.signs) {
    const flicker = sign.flickers ? neonFlicker(t, sign.phase) : 1;
    const pulse = 0.9 + 0.1 * Math.sin(t * 2.3 + sign.phase);
    sign.material.opacity = sign.base * pulse * flicker;
  }

  for (const glow of animated.signGlows) {
    glow.material.opacity = glow.base * (0.82 + 0.18 * Math.sin(t * 2.7 + glow.phase));
  }

  if (animated.focalSign) {
    animated.focalSign.material.opacity =
      animated.focalSign.base * (0.94 + 0.06 * Math.sin(t * 8.4));
  }
  if (animated.focalGlow) {
    animated.focalGlow.sprite.material.opacity =
      animated.focalGlow.base * (0.82 + 0.18 * Math.sin(t * 3.2 + animated.focalGlow.phase));
  }

  for (const beacon of animated.beacons) {
    const pulse = Math.pow(Math.max(0, Math.sin(t * 3.4 + beacon.phase)), 12);
    beacon.sprite.material.opacity = 0.12 + pulse * 0.88;
  }

  for (const bulb of animated.bulbs) {
    bulb.material.opacity = 0.28 + 0.14 * Math.sin(t * 2.1 + bulb.phase);
  }

  for (const lamp of animated.lampGlows) {
    lamp.material.opacity = 0.45 + 0.08 * Math.sin(t * 1.7 + lamp.phase);
  }

  for (const puddle of animated.puddles) {
    puddle.material.opacity =
      puddle.base * (0.68 + 0.32 * Math.sin(t * 1.9 + puddle.phase));
  }

  for (const holo of animated.holo) {
    holo.texture.offset.y = -((t * 0.045) % 1);
    holo.material.opacity =
      holo.base * (0.72 + 0.28 * Math.sin(t * 2.2 + holo.phase));
  }

  if (animated.steam) {
    animated.steam.material.uniforms.uTime.value = t;
  }

  if (animated.subtitle) {
    const duration = CONFIG.durationSec;
    const cut2 = (duration * 2) / 3;
    const u = clamp01((t - cut2) / Math.max(0.001, duration - cut2));
    animated.subtitle.material.opacity =
      animated.subtitle.base * smoothstep(0.42, 0.72, u);
  }

  if (animated.shootingStar) {
    const duration = CONFIG.durationSec;
    const start = duration * 0.42;
    const end = duration * 0.5;
    const p = clamp01((t - start) / Math.max(0.001, end - start));
    const visible = t >= start && t <= end;
    animated.shootingStar.visible = visible;
    if (visible) {
      animated.shootingStar.position.set(
        lerp(-36, 30, p),
        lerp(64, 52, p),
        -118,
      );
      animated.shootingStar.material.opacity = Math.sin(p * Math.PI) * 0.85;
    }
  }
}

function updateCars(t) {
  for (const car of animated.cars) {
    const cfg = car.config;

    if (cfg.straight) {
      const x = -58 + ((t * cfg.speed + cfg.offset) % 116);
      const y = cfg.y + Math.sin(t * 0.8 + 1.1) * 0.35;
      const z = cfg.z + Math.sin(t * 0.45 + 0.7) * 2.4;
      car.group.position.set(x, y, z);
      carLookAt.set(x + 3, y, z + Math.sin(t * 0.45 + 0.9) * 2.4);
    } else {
      const angle = cfg.phase + t * cfg.speed;
      const x = Math.sin(angle) * cfg.rx;
      const y = cfg.y + Math.sin(t * 1.15 + cfg.phase) * 0.4;
      const z = cfg.cz + Math.cos(angle) * cfg.rz;
      car.group.position.set(x, y, z);

      const nextAngle = angle + Math.sign(cfg.speed) * 0.03;
      carLookAt.set(
        Math.sin(nextAngle) * cfg.rx,
        y + Math.sin((t + 0.1) * 1.15 + cfg.phase) * 0.05,
        cfg.cz + Math.cos(nextAngle) * cfg.rz,
      );
    }

    car.group.lookAt(carLookAt);
    car.group.rotateZ(Math.sin(t * 1.6 + cfg.phase) * 0.035);

    const blink = Math.pow(Math.max(0, Math.sin(t * 5.2 + cfg.phase)), 10);
    car.beaconMaterial.opacity = 0.15 + blink * 0.85;
    car.trailMaterial.opacity = 0.34 + 0.16 * Math.sin(t * 3.1 + cfg.phase);

    for (const material of car.engineMaterials) {
      material.opacity = 0.72 + 0.25 * Math.sin(t * 9.0 + cfg.phase);
    }
  }
}

function updateScene(t) {
  updateCamera(t);
  updateRain(t);
  updateSigns(t);
  updateCars(t);

  const duration = CONFIG.durationSec;
  const fadeIn = smoothstep(0, 0.85, t);
  const fadeOut = smoothstep(duration - 1.05, duration - 0.02, t);
  overlayUniforms.uTime.value = t;
  overlayUniforms.uFade.value = Math.min(1, (1 - fadeIn) * 0.9 + fadeOut * 0.98);
}

/* ========================================================================== */
/* 9. FRAME API                                                               */
/* ========================================================================== */

window.renderFrame = function renderFrame(frameIndex) {
  const index = Number(frameIndex);
  if (!Number.isFinite(index) || index < 0) {
    throw new Error(`renderFrame(frameIndex): invalid frame index "${frameIndex}".`);
  }

  const gl = renderer.getContext();
  if (!gl || gl.isContextLost()) {
    throw new Error('WebGL context is lost. Refusing to render a black frame.');
  }

  const t = index / CONFIG.fps;
  updateScene(t);

  renderer.render(scene, camera);
  renderer.autoClear = false;
  try {
    renderer.render(overlayScene, overlayCamera);
  } finally {
    renderer.autoClear = true;
  }

  window.__LAST_FRAME__ = index;
};

function fitPreviewCanvas() {
  if (RENDER_MODE) return;
  const scale = Math.min(
    window.innerWidth / CONFIG.width,
    window.innerHeight / CONFIG.height,
  );
  canvas.style.width = `${Math.max(1, Math.floor(CONFIG.width * scale))}px`;
  canvas.style.height = `${Math.max(1, Math.floor(CONFIG.height * scale))}px`;
}

function startPreview() {
  fitPreviewCanvas();
  window.addEventListener('resize', fitPreviewCanvas);

  if (hint) {
    hint.textContent = `PREVIEW · ${CONFIG.width}×${CONFIG.height} · ${CONFIG.durationSec}s @ ${CONFIG.fps} fps · ?render=1 = покадровый режим`;
  }

  const start = performance.now();

  function loop(now) {
    const elapsed = (now - start) / 1000;
    const t = elapsed % CONFIG.durationSec;

    updateScene(t);
    renderer.render(scene, camera);
    renderer.autoClear = false;
    try {
      renderer.render(overlayScene, overlayCamera);
    } finally {
      renderer.autoClear = true;
    }

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

function showFatalError(error) {
  const message = error && error.stack ? error.stack : String(error);
  window.__SCENE_ERROR__ = message;
  console.error(error);

  if (hint) hint.style.display = 'none';
  if (errorBox) {
    errorBox.hidden = false;
    errorBox.innerHTML = '';
    const title = document.createElement('strong');
    title.textContent = 'Scene / WebGL error';
    const body = document.createElement('div');
    body.textContent = `${message}\n\nПроверь, что браузер поддерживает WebGL, а Three.js установлен через npm и отдаётся локальным сервером.`;
    errorBox.append(title, body);
  }
}

function init() {
  glowTexture = makeGlowTexture();
  puddleTexture = makePuddleTexture();
  trailTexture = makeTrailTexture();
  holoTexture = makeHoloTexture();

  for (let i = 0; i < 6; i += 1) {
    buildingTextures.push(makeWindowTexture(i));
  }

  createRenderer();
  createScene();
  createSky();
  createCity();
  createHolograms();
  createCars();
  createRain();

  renderer.render(scene, camera);
  renderer.autoClear = false;
  renderer.render(overlayScene, overlayCamera);
  renderer.autoClear = true;
}

try {
  init();
  window.renderFrame(0);
  window.__SCENE_READY__ = true;

  if (!RENDER_MODE) {
    startPreview();
  } else if (hint) {
    hint.style.display = 'none';
  }
} catch (error) {
  showFatalError(error);
}
