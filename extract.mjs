import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const html = readFileSync(process.argv[2], 'utf8');
const m = html.match(/<script type="__bundler\/manifest">([\s\S]*?)<\/script>/);
const manifest = JSON.parse(m[1]);
mkdirSync('/tmp/assets', { recursive: true });
const summary = [];
for (const [uuid, entry] of Object.entries(manifest)) {
  let bytes = Buffer.from(entry.data, 'base64');
  if (entry.compressed) { try { bytes = gunzipSync(bytes); } catch {} }
  const mime = entry.mime || '';
  const isText = /javascript|json|jsx|text|ecmascript|xml|svg/.test(mime) || bytes.slice(0, 200).toString('utf8').match(/^[\x09\x0A\x0D\x20-\x7E]+$/);
  summary.push({ uuid, mime, bytes: bytes.length, text: !!isText });
  const ext = mime.includes('javascript') ? 'js' : (mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '');
  writeFileSync(`/tmp/assets/${uuid}.${ext}`, bytes);
}
console.log(JSON.stringify(summary.filter((s) => s.text || s.bytes < 200000), null, 2));
