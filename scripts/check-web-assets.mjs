#!/usr/bin/env node
// Usage: node others/scripts/check/check-web-assets.mjs [web-dist-directory]
// Rebuild into memory with the same Vite config and VITE_* environment. This
// compares actual bytes including lazy chunks without trusting mtimes or Git.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import postcss from 'postcss';
import { build } from 'vite';

const web = fileURLToPath(new URL('../web/', import.meta.url));
const latin = {
  'Fraunces': 'fraunces-latin-full-normal',
  'Atkinson Hyperlegible Next': 'atkinson-hyperlegible-next-latin-wght-normal',
  'Chivo Mono': 'chivo-mono-latin-wght-normal',
};
// Baseline: 1,016 KB JS, 537 KB CSS (including CJK unicode ranges), 181 KB fonts.
// The large official map reference files in public/ are not app chunks.
const limits = { '.js': 1_350_000, '.css': 680_000, '.woff2': 210_000 };
const forbidden = /(?:^|[^\w])(?:dotmap-data|badge-engine|design-drafts|lw-demo|cd-controls)\b/i;

function files(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => relative(dir, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
}

function checkFaces(css, file, assets, faces) {
  postcss.parse(css, { from: file }).walkAtRules('font-face', rule => {
    const props = Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(d => [d.prop, d.value]));
    const family = props['font-family']?.replace(/['"]/g, '');
    const urls = [...(props.src ?? '').matchAll(/url\(\s*['"]?([^'"\s)]+)/gi)].map(m => m[1]);
    const local = urls.filter(url => !url.startsWith('https://fonts.gstatic.cn/'));
    const key = `${family}:${props['unicode-range']}`;
    if (faces.has(key)) throw new Error(`${file}: duplicate font face ${family}`);
    faces.add(key);
    if (family === 'Noto Sans SC' || family === 'Noto Serif SC') {
      if (!props['unicode-range'] || !urls.length || local.length) throw new Error(`${file}: CJK must use CDN unicode ranges`);
    } else if (!Object.hasOwn(latin, family) || local.length !== 1 || !local[0].startsWith(`/assets/${latin[family]}-`)
        || !assets.has(local[0].slice(1))) {
      throw new Error(`${file}: unexpected or missing local font source for ${family}`);
    }
  });
}

export function auditAssets(assets) {
  const bytes = { '.js': 0, '.css': 0, '.woff2': 0 };
  const hashes = new Map();
  const localFonts = new Set();
  const faces = new Set();
  for (const [file, data] of assets) {
    const ext = extname(file).toLowerCase();
    if (forbidden.test(file) || (/\.(?:[cm]?js|css|html|svg)$/i.test(file) && forbidden.test(data.toString()))) {
      throw new Error(`${file}: forbidden design demo asset`);
    }
    if (/\.(?:woff2?|[to]tf|eot)$/i.test(file)) {
      const original = Object.values(latin).find(name => file.startsWith(`assets/${name}-`) && ext === '.woff2');
      if (!original || localFonts.has(original)) throw new Error(`${file}: unexpected local font (no CJK slices)`);
      if (!data.equals(readFileSync(join(web, 'src/assets/fonts', `${original}.woff2`)))) {
        throw new Error(`${file}: font differs from approved Latin source`);
      }
      localFonts.add(original);
    }
    if (!Object.hasOwn(bytes, ext)) continue;
    bytes[ext] += data.length;
    if (bytes[ext] > limits[ext]) throw new Error(`${ext}: ${bytes[ext]} bytes exceeds budget ${limits[ext]}`);
    const hash = createHash('sha256').update(data).digest('hex');
    if (hashes.has(hash)) throw new Error(`${file}: duplicate of ${hashes.get(hash)}`);
    hashes.set(hash, file);
    if (ext === '.css') checkFaces(data.toString(), file, assets, faces);
  }
  if (localFonts.size !== 3) throw new Error('Expected exactly three self-hosted Latin fonts');
  for (const family of [...Object.keys(latin), 'Noto Sans SC', 'Noto Serif SC']) {
    if (![...faces].some(key => key.startsWith(`${family}:`))) throw new Error(`Missing font face: ${family}`);
  }
  return bytes;
}

export function verifyOutput(assets, output, publicDir) {
  const remaining = new Set(assets.keys());
  function verify(file, source) {
    const actual = assets.get(file);
    if (!actual) throw new Error(`${file}: missing build output`);
    if (!actual.equals(Buffer.from(source))) throw new Error(`${file}: stale build output; rebuild with the same VITE_* environment`);
    remaining.delete(file);
  }
  for (const item of output) {
    const paths = item.type === 'chunk' ? item.moduleIds : item.originalFileNames;
    for (const id of paths) if (forbidden.test(id)) throw new Error(`${item.fileName}: forbidden design source ${id}`);
    verify(item.fileName, item.type === 'chunk' ? item.code : item.source);
  }
  for (const file of files(publicDir)) verify(file, readFileSync(join(publicDir, file)));
  if (remaining.size) throw new Error(`Unexpected build output: ${[...remaining].join(', ')}`);
}

export async function checkWebAssets(dist = join(web, 'dist')) {
  const assets = new Map(files(dist).map(file => [file, readFileSync(join(dist, file))]));
  const bytes = auditAssets(assets);
  const previousCwd = process.cwd();
  let bundle;
  try {
    process.chdir(web);
    bundle = await build({ root: web, configLoader: 'native', logLevel: 'silent', build: { write: false } });
  } finally {
    process.chdir(previousCwd);
  }
  verifyOutput(assets, bundle.output, join(web, 'public'));
  return bytes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const bytes = await checkWebAssets(process.argv[2] && resolve(process.argv[2]));
  console.log(`check-web-assets: production sources and output match; bytes: ${JSON.stringify(bytes)}`);
}
