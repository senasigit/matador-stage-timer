#!/usr/bin/env node
/**
 * Membuat paket update isi aplikasi desktop: public/app/manifest.json + public/app/blob/<sha256>.
 * Dijalankan otomatis sebelum `firebase deploy` (lihat firebase.json → hosting.predeploy).
 *
 * Manifest ditandatangani ed25519 dengan kunci privat di luar repo:
 *   ~/.matador-stage-timer/update-key.pem   (atau env ST_UPDATE_KEY = path ke file kunci)
 * Aplikasi desktop hanya memasang update yang tanda tangannya cocok dengan kunci publik di desktop/updater.js.
 * Tanpa kunci privat, script ini hanya memberi peringatan (deploy web tetap jalan, aplikasi tidak di-update).
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'app');
const KEY = process.env.ST_UPDATE_KEY || path.join(os.homedir(), '.matador-stage-timer', 'update-key.pem');
const desktopPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'package.json'), 'utf8'));

if (!fs.existsSync(KEY)) {
  console.warn(`[update] Kunci update tidak ditemukan (${KEY}) — paket update aplikasi desktop TIDAK dibuat.`);
  process.exit(0);
}

function walk(dir, rel, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const abs = path.join(dir, name);
    const r = rel ? rel + '/' + name : name;
    if (r === 'public/app') continue; // paket update itu sendiri
    const st = fs.statSync(abs);
    if (st.isDirectory()) walk(abs, r, out);
    else out.push({ abs, rel: r });
  }
  return out;
}

const files = [{ abs: path.join(ROOT, 'server.js'), rel: 'server.js' }];
walk(path.join(ROOT, 'public'), 'public', files);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'blob'), { recursive: true });

const list = files.map(f => {
  const buf = fs.readFileSync(f.abs);
  const h = crypto.createHash('sha256').update(buf).digest('hex');
  const dst = path.join(OUT, 'blob', h);
  if (!fs.existsSync(dst)) fs.writeFileSync(dst, buf);
  return { p: f.rel, h, n: buf.length };
});

const body = JSON.stringify({
  build: Date.now(),
  created: new Date().toISOString(),
  minShell: 1,
  shell: {
    version: desktopPkg.version,
    url: 'https://github.com/senasigit/matador-stage-timer/releases/latest',
  },
  files: list,
});
const sig = crypto.sign(null, Buffer.from(body), fs.readFileSync(KEY)).toString('base64');
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ body, sig }));
const total = list.reduce((a, f) => a + f.n, 0);
console.log(`[update] Paket update dibuat: ${list.length} file, ${(total / 1024).toFixed(0)} KB, build ${JSON.parse(body).build}`);
