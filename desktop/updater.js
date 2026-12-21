/**
 * Update isi aplikasi (server.js + public/) dari versi online tanpa memasang ulang installer.
 *  - manifest: ONLINE/app/manifest.json  { body: "<json>", sig: "<base64 ed25519>" }
 *  - file:     ONLINE/app/blob/<sha256>
 * Hanya manifest yang ditandatangani kunci Matador (kunci publik di bawah) yang dipasang;
 * setiap file dicek sha256-nya. Update disimpan di userData/content/<build> dan dipakai
 * saat aplikasi dibuka berikutnya (atau saat operator menekan "Mulai ulang untuk update").
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAraC3hUYbnrCWbQRys6wl5isuM+QWXYhvc1ozSTC44t4=
-----END PUBLIC KEY-----`;
const SHELL_API = 1; // naikkan bila isi baru butuh kemampuan aplikasi (main.js/preload.js) yang baru
const RX_PATH = /^(server\.js|public\/[A-Za-z0-9._\-/ ]+)$/;

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } }

function verifyManifest(raw, publicKey = PUBLIC_KEY) {
  if (!raw || typeof raw.body !== 'string' || typeof raw.sig !== 'string') throw new Error('manifest tidak valid');
  const good = crypto.verify(null, Buffer.from(raw.body), publicKey, Buffer.from(raw.sig, 'base64'));
  if (!good) throw new Error('tanda tangan update tidak cocok');
  const m = JSON.parse(raw.body);
  if (!Number.isFinite(m.build) || !Array.isArray(m.files) || !m.files.length) throw new Error('isi manifest tidak lengkap');
  for (const f of m.files) {
    if (!RX_PATH.test(f.p) || f.p.split('/').includes('..') || !/^[a-f0-9]{64}$/.test(f.h)) throw new Error('path file tidak aman: ' + f.p);
  }
  if (!m.files.some(f => f.p === 'server.js')) throw new Error('server.js tidak ada di update');
  return m;
}

class Updater {
  /**
   * @param {object} o
   * @param {string} o.bundledDir  isi bawaan installer (resources/content)
   * @param {string} o.root        userData/content
   * @param {string} o.online      https://matador-stage-timer.web.app
   * @param {(info:object)=>void} [o.onReady]  update baru siap dipakai
   * @param {(shell:object)=>void} [o.onShell] versi installer baru tersedia
   * @param {(msg:string)=>void} [o.log]
   */
  constructor(o) {
    Object.assign(this, o);
    this.log = o.log || (() => {});
    this.publicKey = o.publicKey || PUBLIC_KEY;
    fs.mkdirSync(this.root, { recursive: true });
    this.busy = false;
  }

  bundledBuild() { return (readJson(path.join(this.bundledDir, 'build.json')) || {}).build || 0; }

  /** Folder isi terbaru yang lengkap & tidak ditandai rusak; jika tidak ada, isi bawaan. */
  pick() {
    const bad = new Set((readJson(path.join(this.root, 'bad.json')) || []).map(String));
    const base = this.bundledBuild();
    const cands = fs.readdirSync(this.root)
      .filter(n => /^\d+$/.test(n) && !bad.has(n) && +n > base && fs.existsSync(path.join(this.root, n, '.ok')))
      .sort((a, b) => b - a);
    if (cands.length) return { dir: path.join(this.root, cands[0]), build: +cands[0], bundled: false };
    return { dir: this.bundledDir, build: base, bundled: true };
  }

  markBad(build) {
    const f = path.join(this.root, 'bad.json');
    const list = readJson(f) || [];
    if (!list.includes(build)) list.push(build);
    fs.writeFileSync(f, JSON.stringify(list));
  }

  /** Simpan 2 versi terbaru saja. */
  prune(keepBuild) {
    const all = fs.readdirSync(this.root).filter(n => /^\d+$/.test(n)).sort((a, b) => b - a);
    for (const n of all.slice(2)) if (+n !== keepBuild) fs.rmSync(path.join(this.root, n), { recursive: true, force: true });
    for (const n of fs.readdirSync(this.root)) if (n.startsWith('.tmp-')) fs.rmSync(path.join(this.root, n), { recursive: true, force: true });
  }

  async fetchBuf(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
    return Buffer.from(await r.arrayBuffer());
  }

  /** Cek & unduh update. current = { dir, build } yang sedang dipakai. */
  async check(current, appVersion) {
    if (this.busy) return null;
    this.busy = true;
    try {
      const raw = JSON.parse((await this.fetchBuf(this.online + '/app/manifest.json?t=' + Date.now())).toString('utf8'));
      const m = verifyManifest(raw, this.publicKey);
      if (m.shell && m.shell.version && newer(m.shell.version, appVersion) && this.onShell) this.onShell(m.shell);
      if ((m.minShell || 1) > SHELL_API) { this.log('update isi butuh aplikasi versi baru'); return null; }
      const latest = this.pick();
      if (m.build <= Math.max(current.build, latest.build)) return null;
      const bad = (readJson(path.join(this.root, 'bad.json')) || []);
      if (bad.includes(m.build)) return null;

      const tmp = path.join(this.root, '.tmp-' + m.build);
      fs.rmSync(tmp, { recursive: true, force: true });
      // File yang sama dengan isi sekarang disalin lokal; sisanya diunduh.
      const have = new Map();
      for (const f of listFiles(current.dir)) have.set(f.h, f.abs);
      let down = 0;
      for (const f of m.files) {
        const dst = path.join(tmp, ...f.p.split('/'));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        let buf = have.has(f.h) ? fs.readFileSync(have.get(f.h)) : null;
        if (!buf) { buf = await this.fetchBuf(this.online + '/app/blob/' + f.h); down += buf.length; }
        if (sha(buf) !== f.h) throw new Error('file rusak saat diunduh: ' + f.p);
        fs.writeFileSync(dst, buf);
      }
      fs.writeFileSync(path.join(tmp, 'build.json'), JSON.stringify({ build: m.build, created: m.created }));
      fs.writeFileSync(path.join(tmp, '.ok'), String(Date.now()));
      const fin = path.join(this.root, String(m.build));
      fs.rmSync(fin, { recursive: true, force: true });
      fs.renameSync(tmp, fin);
      this.prune(current.build);
      this.log(`update ${m.build} siap (${m.files.length} file, ${(down / 1024).toFixed(0)} KB diunduh)`);
      const info = { build: m.build, created: m.created, dir: fin };
      if (this.onReady) this.onReady(info);
      return info;
    } finally {
      this.busy = false;
    }
  }
}

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function listFiles(dir) {
  const out = [];
  (function walk(d) {
    let names = [];
    try { names = fs.readdirSync(d); } catch (e) { return; }
    for (const n of names) {
      const abs = path.join(d, n);
      const st = fs.statSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (st.size < 30 * 1024 * 1024) out.push({ abs, h: sha(fs.readFileSync(abs)) });
    }
  })(dir);
  return out;
}
function newer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) > (pb[i] || 0)) return true; if ((pa[i] || 0) < (pb[i] || 0)) return false; }
  return false;
}

module.exports = { Updater, verifyManifest, newer, PUBLIC_KEY };
