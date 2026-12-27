#!/usr/bin/env node
// Copy the staged public web app (dist/ from build-pages.mjs) into desktop/bundle/.
// The Rust desktop build embeds every file in that folder into the portable exe.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'desktop', 'bundle');

if (!fs.existsSync(path.join(DIST, 'index.html')) || !fs.existsSync(path.join(DIST, 'songs.json'))) {
  throw new Error('Missing dist/ web app. Run: npm run build:pages');
}

function copy(from, to) {
  const stat = fs.statSync(from);
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
      if (name.startsWith('_')) continue; // Cloudflare Pages metadata such as _headers
      copy(path.join(from, name), path.join(to, name));
    }
  } else {
    fs.copyFileSync(from, to);
  }
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
copy(DIST, OUT);

// Desktop flags: the app is fully offline, so cloud sync is off, and the
// website-only buttons and Android-only update row are hidden by the page.
const indexPath = path.join(OUT, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
if (!/<head[^>]*>/i.test(html)) throw new Error('desktop bundle index.html has no <head>');
if (!html.includes('window.LABU_DESKTOP')) {
  const flags = '<script>window.LABU_DESKTOP = true; window.LABU_CLOUD_API = \'\';</script>';
  html = html.replace(/<head[^>]*>/i, match => match + '\n' + flags);
  fs.writeFileSync(indexPath, html);
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const files = walk(OUT);
const bytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
console.log(`Staged desktop bundle: ${files.length} files (${(bytes / 1024 / 1024).toFixed(1)} MB) in desktop/bundle/`);
