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
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'app');
const KEY = process.env.ST_UPDATE_KEY || path.join(os.homedir(), '.matador-stage-timer', 'update-key.pem');
// Installer diunduh dari repo publik khusus unduhan (tanpa source code); repo utama tetap privat.
const REPO = 'senasigit/matador-stage-timer-downloads';

/**
 * Versi installer terbaru yang SUDAH ada di GitHub Releases (beserta link unduh langsung per installer),
 * supaya aplikasi tidak menawarkan versi yang installernya belum selesai dibuat.
 */
function latestShell() {
  const gh = args => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] }));
  const ver = t => t.replace('desktop-v', '').split('.').map(Number);
  const cmp = (a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; };
  const rels = gh(['release', 'list', '--repo', REPO, '--limit', '30', '--json', 'tagName,isDraft,isPrerelease'])
    .filter(r => /^desktop-v\d+\.\d+\.\d+$/.test(r.tagName) && !r.isDraft && !r.isPrerelease)
    .map(r => r.tagName).sort(cmp);
  for (const tag of rels) {
    const rel = gh(['release', 'view', tag, '--repo', REPO, '--json', 'assets,url']);
    const assets = {};
    for (const a of rel.assets || []) {
      const m = /-(mac|win)-(arm64|x64)\.(dmg|exe)$/.exec(a.name);
      if (m) assets[m[1] + '-' + m[2]] = `https://github.com/${REPO}/releases/download/${tag}/${encodeURIComponent(a.name)}`;
    }
    if (assets['mac-arm64'] && assets['mac-x64'] && assets['win-x64']) {
      return { version: tag.replace('desktop-v', ''), url: rel.url, assets };
    }
  }
  return null;
}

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

let prevShell = null;
try { prevShell = JSON.parse(JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.json'), 'utf8')).body).shell || null; } catch (e) { /* belum ada */ }
let shell = null;
try { shell = latestShell(); } catch (e) { console.warn('[update] Tidak bisa membaca GitHub Releases (gh):', e.message.split('\n')[0]); }
if (!shell) shell = prevShell;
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
  shell: shell || undefined,
  files: list,
});
const sig = crypto.sign(null, Buffer.from(body), fs.readFileSync(KEY)).toString('base64');
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ body, sig }));
const total = list.reduce((a, f) => a + f.n, 0);
console.log(`[update] Paket update dibuat: ${list.length} file, ${(total / 1024).toFixed(0)} KB, build ${JSON.parse(body).build}` +
  (shell ? `, installer terbaru ${shell.version}` : ', info installer tidak ada'));
