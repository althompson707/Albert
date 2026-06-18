// Render the Claude Design "AI Agents Video" bundle to an MP4.
//
// The bundle is a React app (custom timeline framework) that loads React,
// ReactDOM and Babel from unpkg at runtime — all blocked by this environment's
// egress policy, so we serve them from local npm installs via request
// interception. We also patch the bundled component to (a) disable autoplay and
// (b) expose the Stage's setTime, letting us drive the playhead deterministically
// and capture one crisp 1080x1350 frame per timestamp regardless of render speed.
//
// Usage: node make-video.mjs [--out ai-agents.mp4] [--fps 30] [--scale 1]
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i !== -1 ? process.argv[i + 1] : d; };
const SRC = resolve(arg('html', 'ai-agents-video.html'));
const OUT = resolve(arg('out', 'ai-agents.mp4'));
const FPS = parseInt(arg('fps', '30'), 10);
const SCALE = parseInt(arg('scale', '1'), 10);
const VW = 1080, VH = 1350, BAR = 44;
const COMPONENT_UUID = 'a671498d-7b5d-49d1-b875-8be03a44a48b';

const reactUMD = readFileSync('node_modules/react/umd/react.production.min.js');
const reactDomUMD = readFileSync('node_modules/react-dom/umd/react-dom.production.min.js');
const babelUMD = readFileSync('node_modules/@babel/standalone/babel.min.js');

// ---- 1. Patch the bundled component inside the manifest ----------------------
let html = readFileSync(SRC, 'utf8');
const mTag = html.match(/(<script type="__bundler\/manifest">)([\s\S]*?)(<\/script>)/);
const manifest = JSON.parse(mTag[2]);
const entry = manifest[COMPONENT_UUID];
let code = Buffer.from(entry.data, 'base64');
if (entry.compressed) code = gunzipSync(code);
code = code.toString('utf8');

const before = code;
code = code.replace(
  'const [playing, setPlaying] = React.useState(autoplay);',
  'const [playing, setPlaying] = React.useState(false);',
);
code = code.replace(
  'const ctxValue = React.useMemo(',
  'if (typeof window !== "undefined") { window.__dcSetTime = setTime; window.__dcDuration = duration; }\n  const ctxValue = React.useMemo(',
);
if (code === before) throw new Error('patch anchors not found — component source changed');
entry.data = Buffer.from(code, 'utf8').toString('base64');
entry.compressed = false;
html = html.slice(0, mTag.index) + mTag[1] + JSON.stringify(manifest) + mTag[3] + html.slice(mTag.index + mTag[0].length);

// ---- 2. Serve patched HTML + intercept the CDN libs --------------------------
const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await puppeteer.launch({
  args: [...chromium.args, '--no-sandbox', '--force-color-profile=srgb'],
  executablePath: await chromium.executablePath(),
  headless: true,
});
const frameDir = mkdtempSync(join(tmpdir(), 'frames-'));
try {
  const page = await browser.newPage();
  await page.setViewport({ width: VW, height: VH + BAR, deviceScaleFactor: SCALE });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (/react-dom/.test(u)) return req.respond({ status: 200, contentType: 'application/javascript', body: reactDomUMD });
    if (/babel/i.test(u)) return req.respond({ status: 200, contentType: 'application/javascript', body: babelUMD });
    if (/unpkg\.com\/react|react\.production/.test(u)) return req.respond({ status: 200, contentType: 'application/javascript', body: reactUMD });
    return req.continue();
  });
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 160)));

  await page.goto(`http://127.0.0.1:${port}/v.html`, { waitUntil: 'load', timeout: 60000 });
  // Wait for the framework to mount and expose the playhead control.
  await page.waitForFunction('typeof window.__dcSetTime === "function"', { timeout: 30000 });
  // Hide the music toggle (a UI control, not part of the composition).
  await page.addStyleTag({ content: 'button[title="Mute music"],button[title="Unmute music"]{display:none!important}' });

  const duration = await page.evaluate('window.__dcDuration');
  const totalFrames = Math.round(duration * FPS);
  console.log(`duration=${duration}s fps=${FPS} -> ${totalFrames} frames @ ${VW}x${VH}x${SCALE}`);

  const clip = { x: 0, y: 0, width: VW, height: VH };
  for (let f = 0; f < totalFrames; f++) {
    const t = Math.min(f / FPS, duration);
    await page.evaluate((tt) => new Promise((res) => {
      window.__dcSetTime(tt);
      requestAnimationFrame(() => requestAnimationFrame(res)); // commit + paint
    }), t);
    const buf = await page.screenshot({ type: 'png', clip });
    writeFileSync(join(frameDir, `f-${String(f).padStart(5, '0')}.png`), buf);
    if (f % FPS === 0) process.stdout.write(`  ${f}/${totalFrames}\r`);
  }
  console.log(`\n  captured ${totalFrames} frames`);
} finally {
  await browser.close();
  server.close();
}

// ---- 3. Encode -------------------------------------------------------------
await new Promise((res, rej) => {
  const ff = spawn('ffmpeg', [
    '-y', '-framerate', String(FPS), '-i', join(frameDir, 'f-%05d.png'),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-crf', '18',
    '-movflags', '+faststart', OUT,
  ], { stdio: ['ignore', 'inherit', 'inherit'] });
  ff.on('exit', (c) => (c === 0 ? res() : rej(new Error('ffmpeg ' + c))));
});
rmSync(frameDir, { recursive: true, force: true });
console.log('Done:', OUT);
