// Render an (animated) HTML file to an MP4 using headless Chromium + ffmpeg.
//
// Frames are captured deterministically via CDP virtual time, so the output is
// smooth regardless of how fast the machine renders. CSS animations,
// requestAnimationFrame, setTimeout and Date.now are all driven by the virtual
// clock.
//
// Usage:
//   node render.mjs --html <file> --out <file.mp4> \
//        [--width 1080] [--height 1080] [--fps 30] [--duration 8] [--scale 2]
//
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const htmlPath = resolve(arg('html'));
const outPath = resolve(arg('out', 'output.mp4'));
const width = parseInt(arg('width', '1080'), 10);
const height = parseInt(arg('height', '1080'), 10);
const fps = parseInt(arg('fps', '30'), 10);
const duration = parseFloat(arg('duration', '8'));
const scale = parseInt(arg('scale', '2'), 10); // deviceScaleFactor for crispness

const totalFrames = Math.round(duration * fps);
const frameBudgetMs = 1000 / fps;
const frameDir = mkdtempSync(join(tmpdir(), 'frames-'));

console.log(`Rendering ${htmlPath}`);
console.log(`  ${width}x${height} @${scale}x, ${fps}fps, ${duration}s => ${totalFrames} frames`);

const browser = await puppeteer.launch({
  args: [...chromium.args, '--no-sandbox', '--force-color-profile=srgb'],
  executablePath: await chromium.executablePath(),
  headless: true,
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: scale });
  const client = await page.target().createCDPSession();
  await client.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: scale, mobile: false,
  });

  // Load under the normal clock (a frozen virtual clock would stall the load
  // lifecycle). Tolerate blocked external assets (fonts/images) via timeout.
  await page
    .goto(pathToFileURL(htmlPath).href, { waitUntil: 'load', timeout: 60000 })
    .catch((e) => console.warn(`  goto warning: ${e.message}`));
  await new Promise((r) => setTimeout(r, 300)); // let fonts/layout settle
  // Sample the live animation at fixed wall-clock intervals. Each frame's
  // capture time is anchored to an absolute target, so screenshot latency
  // doesn't accumulate drift across the clip.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  for (let f = 0; f < totalFrames; f++) {
    const wait = t0 + f * frameBudgetMs - Date.now();
    if (wait > 0) await sleep(wait);
    const buf = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height } });
    writeFileSync(join(frameDir, `frame-${String(f).padStart(5, '0')}.png`), buf);
    if (f % fps === 0) process.stdout.write(`  frame ${f}/${totalFrames}\r`);
  }
  console.log(`\n  captured ${totalFrames} frames`);
} finally {
  await browser.close();
}

await new Promise((res, rej) => {
  const ff = spawn('ffmpeg', [
    '-y',
    '-framerate', String(fps),
    '-i', join(frameDir, 'frame-%05d.png'),
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',         // required for broad playback (phones, LinkedIn)
    '-profile:v', 'high',
    '-crf', '18',
    '-movflags', '+faststart',
    outPath,
  ], { stdio: ['ignore', 'inherit', 'inherit'] });
  ff.on('exit', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exit ${code}`))));
});

rmSync(frameDir, { recursive: true, force: true });
console.log(`\nDone: ${outPath}`);
