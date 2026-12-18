import http from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

/* ========================================================================== */
/* Paths and config                                                           */
/* ========================================================================== */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_DIR = path.join(ROOT, 'output');
const OUTPUT_FILE = path.join(OUTPUT_DIR, 'movie.mp4');

function readEnvNumber(name, min, max, integer = false) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  let value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number, received "${raw}".`);
  }
  if (integer) value = Math.round(value);
  if (value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}, received "${raw}".`);
  }
  return value;
}

function makeEven(value) {
  return Math.max(2, Math.round(value / 2) * 2);
}

function readOverrides() {
  return {
    width: readEnvNumber('WIDTH', 240, 2160, true),
    height: readEnvNumber('HEIGHT', 480, 3840, true),
    fps: readEnvNumber('FPS', 1, 60, true),
    durationSec: readEnvNumber('DURATION', 1, 120, false),
  };
}

function buildPageUrl(port, overrides) {
  const url = new URL(`http://127.0.0.1:${port}/src/index.html`);
  url.searchParams.set('render', '1');
  if (overrides.width !== undefined) url.searchParams.set('width', String(makeEven(overrides.width)));
  if (overrides.height !== undefined) url.searchParams.set('height', String(makeEven(overrides.height)));
  if (overrides.fps !== undefined) url.searchParams.set('fps', String(overrides.fps));
  if (overrides.durationSec !== undefined) {
    url.searchParams.set('duration', String(overrides.durationSec));
  }
  return url;
}

/* ========================================================================== */
/* Tiny static server                                                         */
/* ========================================================================== */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer() {
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Bad request');
        return;
      }

      if (pathname === '/' || pathname === '') {
        response.writeHead(302, { Location: '/src/index.html' });
        response.end();
        return;
      }

      const filePath = path.resolve(ROOT, `.${pathname}`);
      if (filePath !== ROOT && !filePath.startsWith(`${ROOT}${path.sep}`)) {
        response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Forbidden');
        return;
      }

      const info = await stat(filePath).catch(() => null);
      if (!info || !info.isFile()) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not found');
        return;
      }

      const headers = {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': 'no-store',
      };

      response.writeHead(200, headers);
      if (request.method === 'HEAD') {
        response.end();
        return;
      }

      const stream = createReadStream(filePath);
      stream.on('error', () => {
        if (!response.headersSent) {
          response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        response.end('Read error');
      });
      stream.pipe(response);
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(`Server error: ${error.message}`);
    }
  });

  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      resolve(server);
    });
  });
}

/* ========================================================================== */
/* JPEG sanity check                                                          */
/* ========================================================================== */

function jpegDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    throw new Error('Screenshot is empty or is not a Buffer.');
  }
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new Error('Screenshot is not a JPEG (missing SOI marker).');
  }

  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    let marker = buffer[offset + 1];
    offset += 2;

    if (marker === 0xd8 || marker === 0xd9) continue;
    if (marker === 0xda) break;

    if (offset + 2 > buffer.length) break;
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) break;

    const isStartOfFrame =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isStartOfFrame) {
      return {
        height: buffer.readUInt16BE(offset + 3),
        width: buffer.readUInt16BE(offset + 5),
      };
    }

    offset += segmentLength;
  }

  throw new Error('Could not read JPEG dimensions.');
}

/* ========================================================================== */
/* FFmpeg                                                                     */
/* ========================================================================== */

function spawnFfmpeg(config) {
  const binary = process.env.FFMPEG_PATH || 'ffmpeg';
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'image2pipe',
    '-c:v',
    'mjpeg',
    '-framerate',
    String(config.fps),
    '-i',
    'pipe:0',
    '-an',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-color_range',
    'tv',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-movflags',
    '+faststart',
    '-r',
    String(config.fps),
    OUTPUT_FILE,
  ];

  const child = spawn(binary, args, {
    stdio: ['pipe', 'ignore', 'pipe'],
  });

  const state = {
    stderr: '',
    spawnError: null,
    stdinError: null,
    exitCode: null,
    resolveClose: null,
  };

  const closePromise = new Promise((resolve) => {
    state.resolveClose = resolve;
  });

  child.once('error', (error) => {
    state.spawnError = error;
    state.resolveClose();
  });

  child.once('close', (code) => {
    state.exitCode = code;
    state.resolveClose();
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    state.stderr = `${state.stderr}${chunk}`.slice(-16000);
  });

  child.stdin.on('error', (error) => {
    state.stdinError = error;
  });

  return { child, state, closePromise, binary };
}

async function waitForFfmpegStart(ffmpeg) {
  if (ffmpeg.state.spawnError || ffmpeg.child.pid) return;

  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 500);
    ffmpeg.child.once('spawn', () => {
      clearTimeout(timer);
      resolve();
    });
    ffmpeg.child.once('error', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  if (ffmpeg.state.spawnError) {
    throw new Error(
      `Cannot start "${ffmpeg.binary}": ${ffmpeg.state.spawnError.message}. ` +
        'Install FFmpeg (sudo apt-get install -y ffmpeg) or set FFMPEG_PATH.',
    );
  }
}

function writeFrame(ffmpeg, buffer) {
  const { child, state } = ffmpeg;

  if (state.spawnError) {
    return Promise.reject(new Error(`FFmpeg failed to start: ${state.spawnError.message}`));
  }
  if (state.stdinError) {
    return Promise.reject(new Error(`FFmpeg stdin error: ${state.stdinError.message}`));
  }
  if (state.exitCode !== null) {
    return Promise.reject(
      new Error(`FFmpeg exited before the frame was written (code ${state.exitCode}).`),
    );
  }
  if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) {
    return Promise.reject(new Error('FFmpeg stdin is not writable.'));
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      child.stdin.off('error', onError);
      child.stdin.off('drain', onDrain);
      child.off('close', onClose);
    };

    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };

    const onError = (error) => finish(error);
    const onDrain = () => finish();
    const onClose = (code) => {
      finish(new Error(`FFmpeg exited while receiving a frame (code ${code}).`));
    };

    const timer = setTimeout(() => {
      finish(new Error('FFmpeg stdin stalled for 30 seconds.'));
    }, 30000);

    child.stdin.once('error', onError);
    child.stdin.once('drain', onDrain);
    child.once('close', onClose);

    try {
      const accepted = child.stdin.write(buffer);
      if (accepted) finish();
    } catch (error) {
      finish(error);
    }
  });
}

/* ========================================================================== */
/* Page state helpers                                                         */
/* ========================================================================== */

async function waitForSceneReady(page, pageErrors, consoleErrors) {
  try {
    await page.waitForFunction(
      () => window.__SCENE_READY__ === true || Boolean(window.__SCENE_ERROR__),
      null,
      { timeout: 120000 },
    );
  } catch (error) {
    const details = [...pageErrors, ...consoleErrors].join('\n');
    throw new Error(`The Three.js scene did not become ready. ${details || error.message}`);
  }
}

async function readPageState(page) {
  return page.evaluate(() => {
    const canvasElement = document.getElementById('movie-canvas');
    return {
      ready: window.__SCENE_READY__ === true,
      error: window.__SCENE_ERROR__,
      gl: window.__GL_INFO__,
      config: window.CONFIG,
      hasRenderFrame: typeof window.renderFrame === 'function',
      canvas: canvasElement
        ? { width: canvasElement.width, height: canvasElement.height }
        : null,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio,
      },
    };
  });
}

function validatePageState(state, overrides) {
  if (!state.ready || state.error) {
    throw new Error(
      `WebGL/Three.js initialization failed: ${state.error ?? 'scene not ready'}\n` +
        `GL info: ${JSON.stringify(state.gl, null, 2)}`,
    );
  }
  if (!state.hasRenderFrame) {
    throw new Error('window.renderFrame is missing. The scene module did not initialize correctly.');
  }
  if (!state.config) {
    throw new Error('window.CONFIG is missing.');
  }

  const config = state.config;
  const checks = [
    [
      'width',
      Number.isInteger(config.width) &&
        config.width >= 240 &&
        config.width <= 2160 &&
        config.width % 2 === 0,
      'an even integer between 240 and 2160',
    ],
    [
      'height',
      Number.isInteger(config.height) &&
        config.height >= 480 &&
        config.height <= 3840 &&
        config.height % 2 === 0,
      'an even integer between 480 and 3840',
    ],
    [
      'fps',
      Number.isInteger(config.fps) && config.fps >= 1 && config.fps <= 60,
      'an integer between 1 and 60',
    ],
    [
      'durationSec',
      typeof config.durationSec === 'number' &&
        Number.isFinite(config.durationSec) &&
        config.durationSec >= 1 &&
        config.durationSec <= 120,
      'a number between 1 and 120',
    ],
  ];

  for (const [key, ok, description] of checks) {
    if (!ok) {
      throw new Error(`CONFIG.${key} must be ${description}; got ${JSON.stringify(config[key])}.`);
    }
  }

  for (const key of ['width', 'height', 'fps', 'durationSec']) {
    if (overrides[key] === undefined) continue;
    const expectedValue =
      key === 'width' || key === 'height' ? makeEven(overrides[key]) : overrides[key];
    if (Math.abs(config[key] - expectedValue) > 1e-6) {
      throw new Error(`CONFIG mismatch for "${key}": page=${config[key]} expected=${expectedValue}.`);
    }
  }

  if (
    !state.canvas ||
    state.canvas.width !== config.width ||
    state.canvas.height !== config.height
  ) {
    throw new Error(
      `Canvas buffer is ${state.canvas?.width}×${state.canvas?.height}, expected ` +
        `${config.width}×${config.height}.`,
    );
  }

  return config;
}

/* ========================================================================== */
/* Main                                                                       */
/* ========================================================================== */

async function main() {
  const overrides = readOverrides();
  const overrideSummary = Object.entries(overrides)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(', ');

  console.log('');
  console.log('  NEON RAIN — procedural 3D mini film');
  console.log('  ------------------------------------------------');
  console.log(
    overrideSummary
      ? `  env overrides : ${overrideSummary}`
      : '  config        : CONFIG from src/scene.js (no env overrides)',
  );
  console.log('');

  await mkdir(OUTPUT_DIR, { recursive: true });
  await rm(OUTPUT_FILE, { force: true });

  const server = await startStaticServer();
  const port = server.address().port;
  const url = buildPageUrl(port, overrides);

  let browser = null;
  let ffmpeg = null;
  let success = false;

  try {
    console.log('[browser] launching Chromium with SwiftShader WebGL…');
    browser = await chromium.launch({
      headless: true,
      args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-webgl',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu-sandbox',
        '--hide-scrollbars',
        '--mute-audio',
        '--force-color-profile=srgb',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
      ],
    });

    const initialViewport = {
      width: overrides.width !== undefined ? makeEven(overrides.width) : 1080,
      height: overrides.height !== undefined ? makeEven(overrides.height) : 1920,
    };

    const context = await browser.newContext({
      viewport: initialViewport,
      deviceScaleFactor: 1,
      isMobile: false,
      hasTouch: false,
      colorScheme: 'dark',
      locale: 'en-US',
      timezoneId: 'UTC',
    });

    const page = await context.newPage();
    page.setDefaultTimeout(120000);

    const pageErrors = [];
    const consoleErrors = [];

    page.on('pageerror', (error) => {
      pageErrors.push(error.message);
      console.error(`[browser error] ${error.message}`);
    });

    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
        console.error(`[browser console] ${message.text()}`);
      }
    });

    page.on('requestfailed', (request) => {
      console.error(
        `[browser request failed] ${request.url()} — ${request.failure()?.errorText ?? 'unknown'}`,
      );
    });

    page.on('crash', () => {
      console.error('[browser] page crashed');
    });

    console.log(`[browser] opening ${url.pathname}…`);
    await page.goto(url.href, { waitUntil: 'load', timeout: 120000 });
    await waitForSceneReady(page, pageErrors, consoleErrors);

    let state = await readPageState(page);
    let config = validatePageState(state, overrides);

    const viewportMatches = () =>
      state.viewport.width === config.width &&
      state.viewport.height === config.height &&
      state.viewport.dpr === 1;

    if (!viewportMatches()) {
      console.log(
        `[browser] CONFIG is ${config.width}×${config.height}; resizing viewport from ` +
          `${initialViewport.width}×${initialViewport.height}…`,
      );
      await page.setViewportSize({ width: config.width, height: config.height });
      state = await readPageState(page);
      config = validatePageState(state, overrides);
    }

    if (!viewportMatches()) {
      throw new Error(
        `Viewport must be exactly ${config.width}×${config.height} with DPR 1; got ` +
          `${state.viewport.width}×${state.viewport.height} @ ${state.viewport.dpr}.`,
      );
    }

    const totalFrames = Math.max(1, Math.round(config.fps * config.durationSec));

    console.log('');
    console.log(`  resolution : ${config.width}×${config.height}`);
    console.log(`  fps        : ${config.fps}`);
    console.log(`  duration   : ${config.durationSec}s`);
    console.log(`  frames     : ${totalFrames}`);
    console.log(`  output     : ${path.relative(ROOT, OUTPUT_FILE)}`);
    console.log('');
    console.log(
      `[webgl] ${state.gl?.version ?? 'unknown'} | ${state.gl?.renderer ?? 'unknown'}`,
    );
    if (/swiftshader/i.test(state.gl?.renderer ?? '')) {
      console.log('[webgl] software rasterizer confirmed (SwiftShader).');
    } else {
      console.log('[webgl] note: hardware/other renderer detected; rendering will still be deterministic.');
    }

    const canvasLocator = page.locator('#movie-canvas');
    const box = await canvasLocator.boundingBox();
    if (
      !box ||
      Math.round(box.width) !== config.width ||
      Math.round(box.height) !== config.height
    ) {
      throw new Error(
        `Canvas CSS box is ${box?.width}×${box?.height}, expected ${config.width}×${config.height}.`,
      );
    }

    ffmpeg = spawnFfmpeg(config);
    await waitForFfmpegStart(ffmpeg);
    console.log('[ffmpeg] H.264 encoder ready');

    const startedAt = Date.now();
    let nextMilestone = 10;

    for (let frame = 0; frame < totalFrames; frame += 1) {
      const frameStartedAt = Date.now();

      try {
        await page.evaluate((index) => window.renderFrame(index), frame);
      } catch (error) {
        throw new Error(`Frame ${frame} failed inside the browser: ${error.message}`);
      }

      const screenshot = await canvasLocator.screenshot({
        type: 'jpeg',
        quality: 95,
        timeout: 120000,
      });

      if (!screenshot || screenshot.length < 1000) {
        throw new Error(`Frame ${frame} screenshot is unexpectedly small.`);
      }

      if (frame === 0 || frame % 30 === 0 || frame === totalFrames - 1) {
        const size = jpegDimensions(screenshot);
        if (size.width !== config.width || size.height !== config.height) {
          throw new Error(
            `Frame ${frame} screenshot is ${size.width}×${size.height}, expected ` +
              `${config.width}×${config.height}. Check deviceScaleFactor and CSS size.`,
          );
        }
      }

      await writeFrame(ffmpeg, screenshot);

      if (frame === 0) {
        console.log(`[render] first frame took ${Date.now() - frameStartedAt} ms`);
      }

      const percent = Math.floor(((frame + 1) / totalFrames) * 100);
      while (nextMilestone <= percent) {
        console.log(
          `[render] ${String(nextMilestone).padStart(3, ' ')}% — ` +
            `${frame + 1}/${totalFrames} frames`,
        );
        nextMilestone += 10;
      }
    }

    const lastFrame = await page.evaluate(() => window.__LAST_FRAME__);
    if (lastFrame !== totalFrames - 1) {
      throw new Error(`Last rendered frame is ${lastFrame}, expected ${totalFrames - 1}.`);
    }

    ffmpeg.child.stdin.end();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ffmpeg.child.kill('SIGKILL');
        reject(new Error('FFmpeg did not finish within 120 seconds after the last frame.'));
      }, 120000);

      ffmpeg.closePromise.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });

    if (ffmpeg.state.spawnError) {
      throw new Error(`FFmpeg failed: ${ffmpeg.state.spawnError.message}`);
    }
    if (ffmpeg.state.exitCode !== 0) {
      throw new Error(
        `FFmpeg exited with code ${ffmpeg.state.exitCode}.\n${ffmpeg.state.stderr.trim()}`,
      );
    }

    const outputInfo = await stat(OUTPUT_FILE);
    if (!outputInfo.isFile() || outputInfo.size < 10000) {
      throw new Error('FFmpeg finished, but output/movie.mp4 is missing or too small.');
    }

    const seconds = (Date.now() - startedAt) / 1000;
    console.log('');
    console.log(`[done] output/movie.mp4 — ${(outputInfo.size / 1024 / 1024).toFixed(2)} MB`);
    console.log(`[done] ${totalFrames} frames in ${seconds.toFixed(1)}s`);
    console.log('');

    success = true;
  } finally {
    if (ffmpeg && ffmpeg.state.exitCode === null) {
      ffmpeg.child.kill('SIGKILL');
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    if (!success) {
      await rm(OUTPUT_FILE, { force: true }).catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error('');
  console.error('[render] FAILED');
  console.error(error?.stack ?? String(error));
  console.error('');
  console.error('Troubleshooting:');
  console.error('  • WebGL: npx playwright install chromium --with-deps');
  console.error('  • CPU WebGL: keep --use-angle=swiftshader and --enable-unsafe-swiftshader');
  console.error('  • FFmpeg: sudo apt-get install -y ffmpeg (or set FFMPEG_PATH)');
  console.error('  • Output size must match CONFIG and use deviceScaleFactor: 1');
  console.error('');
  process.exitCode = 1;
});
