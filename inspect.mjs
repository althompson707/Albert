import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve, basename } from 'node:path';

const reactUMD = readFileSync('node_modules/react/umd/react.production.min.js');
const reactDomUMD = readFileSync('node_modules/react-dom/umd/react-dom.production.min.js');
const file = resolve(process.argv[2]);
const html = readFileSync(file);

const server = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/${basename(file)}`;

const browser = await puppeteer.launch({
  args: [...chromium.args, '--no-sandbox'],
  executablePath: await chromium.executablePath(),
  headless: true,
});
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
await page.setRequestInterception(true);
page.on('request', (req) => {
  const u = req.url();
  if (/react-dom/.test(u)) return req.respond({ status: 200, contentType: 'application/javascript', body: reactDomUMD });
  if (/unpkg\.com\/react|react\.production/.test(u)) return req.respond({ status: 200, contentType: 'application/javascript', body: reactUMD });
  return req.continue();
});
page.on('console', async (m) => {
  try {
    const args = await Promise.all(m.args().map((a) => a.jsonValue().catch(() => '?')));
    console.log('[page]', ...args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a)).slice(0, 400)));
  } catch { console.log('[page]', m.text().slice(0, 200)); }
});
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));
await page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch((e) => console.log('goto:', e.message));
await new Promise((r) => setTimeout(r, 6000));

const info = await page.evaluate(() => {
  const out = {};
  const root = document.querySelector('[data-video-root]');
  out.childCount = root ? root.querySelectorAll('*').length : 0;
  out.errText = document.getElementById('__bundler_err')?.textContent || null;
  out.bodyText = (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300);
  out.screenLabels = [...document.querySelectorAll('[data-screen-label]')].map((e) => e.getAttribute('data-screen-label'));
  // hunt globals for a player / duration
  out.globals = Object.keys(window).filter((k) => /video|player|scene|duration|frame|timeline|dc/i.test(k));
  return out;
});
console.log(JSON.stringify(info, null, 2));
await page.screenshot({ path: '/tmp/inspect.png' });
await browser.close();
server.close();
console.log('screenshot -> /tmp/inspect.png');
