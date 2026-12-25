#!/usr/bin/env node
/*
 * MATADOR TV — Stage Timer
 * Server ringan tanpa dependensi (cukup Node.js 18+).
 *
 *   HTTP  :3000  halaman web + API (Controller FOH, Layar Panggung, Remote HP)
 *   SSE          sinkron real-time ke semua perangkat
 *   OSC   :7777  trigger dari QLab (UDP)
 *
 * Variabel lingkungan opsional: PORT, OSC_PORT, PIN
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');
const Core = require('./public/js/core.js');
const Engine = require('./public/js/engine.js');

const VERSION = '1.0.0';
const PORT = toInt(process.env.PORT, 3000);
const OSC_PORT = toInt(process.env.OSC_PORT, 7777);
const PIN = String(process.env.PIN || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.ST_DATA_DIR || path.join(__dirname, 'data');
const SECURE_FILE = path.join(DATA_DIR, 'secure.json');
const APP = process.env.ST_APP === '1';            // dijalankan dari aplikasi desktop: wajib login Google
const ONLINE = String(process.env.ST_ONLINE || 'https://matador-stage-timer.web.app').replace(/\/+$/, '');
const EMU = process.env.ST_EMU === '1';            // uji dengan Firebase Emulator
const LOGIN_DAYS = 30;
const DATA_FILE = path.join(DATA_DIR, 'state.json');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const MAX_UPLOAD = 300 * 1024 * 1024;
const SERVER_TZ = detectTz();

// Dokumen: PDF & gambar tampil langsung; file Office dikonversi ke PDF.
const DOC_KIND = { pdf: 'pdf', jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image' };
const OFFICE_EXT = ['ppt', 'pptx', 'pps', 'ppsx', 'key', 'doc', 'docx', 'rtf', 'odt', 'pages', 'xls', 'xlsx', 'ods', 'numbers', 'odp'];
const IWORK_APP = {
  ppt: 'Keynote', pptx: 'Keynote', pps: 'Keynote', ppsx: 'Keynote', key: 'Keynote',
  doc: 'Pages', docx: 'Pages', rtf: 'Pages', pages: 'Pages',
  xls: 'Numbers', xlsx: 'Numbers', numbers: 'Numbers',
};

function toInt(v, d) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; }
function detectTz() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } }
const uid = () => crypto.randomBytes(5).toString('hex');
Engine.setUid(uid);
const { str, hasTarget, normalizeAction, isExternal } = Engine;

// ───────────────────────────── State ─────────────────────────────

function loadState() {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[data] state.json tidak terbaca, memakai data awal:', e.message);
  }
  return Engine.normalize(raw, { docExists: f => fs.existsSync(path.join(MEDIA_DIR, f)) });
}

const state = loadState();

// ───────────────────────────── Kunci perangkat & login (tidak pernah dikirim ke browser lain) ─────────────────────────────
function loadSecure() {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(SECURE_FILE, 'utf8')) || {}; } catch (e) { j = {}; }
  if (!/^[a-z0-9]{24,64}$/.test(j.key || '')) j.key = randomKey(24);
  if (!j.login || typeof j.login !== 'object' || !j.login.rt) j.login = null;
  return j;
}
function randomKey(n) {
  const A = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(n), b => A[b % A.length]).join('');
}
const secure = loadSecure();
function saveSecure() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(SECURE_FILE, JSON.stringify(secure, null, 2), { mode: 0o600 });
  } catch (e) { console.error('Gagal menyimpan secure.json:', e.message); }
}
saveSecure();
const loggedIn = () => !!(secure.login && Date.now() - (secure.login.verifiedAt || 0) < LOGIN_DAYS * 86400000);
const needLogin = () => APP && !loggedIn();

function isLocalReq(req) {
  const a = String(req.socket.remoteAddress || '');
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}
function keyOk(req, q) {
  if (isLocalReq(req)) return true;
  const k = String(req.headers['x-key'] || (q && q.k) || '').toLowerCase();
  return k.length === secure.key.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(secure.key));
}
/** Cek akses: login aplikasi (mode aplikasi) + kunci perangkat (perangkat lain di jaringan). */
function gate(req, q) {
  if (needLogin()) return { code: 401, error: 'Aplikasi belum login — masuk dengan akun Google kru di komputer FOH', login: true };
  if (!keyOk(req, q)) return { code: 403, error: 'Perangkat belum dipasangkan — buka link / scan QR dari controller FOH', key: true };
  return null;
}
let saveTimer = null;

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.warn('[data] gagal menyimpan:', e.message);
  }
}
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); }

// ───────────────────────────── Perintah ─────────────────────────────
// Logika timer, pesan, layar & dokumen ada di public/js/engine.js (dipakai juga oleh mode online).

// Perintah khusus server lokal (integrasi stagetimer.io).
const SERVER_ACTIONS = {
  bridge(S, p) {
    const b = S.bridge;
    if (p.enabled !== undefined) b.enabled = !!p.enabled;
    if (p.roomId !== undefined) { const r = str(p.roomId, 40).trim(); if (r !== b.roomId) b.messageId = ''; b.roomId = r; }
    if (typeof p.apiKey === 'string' && p.apiKey.trim()) b.apiKey = str(p.apiKey, 200).trim();
    if (p.clearKey) b.apiKey = '';
    setBridgeStatus(b.enabled ? 'idle' : 'off', b.enabled ? 'Aktif — menunggu perintah' : '', true);
  },
  bridge_test() { bridgeTest(); },
};

function removeAssetFiles(d) {
  for (const f of new Set([d.src, d.file].filter(Boolean))) fs.unlink(path.join(MEDIA_DIR, path.basename(f)), () => {});
}

// Hapus file di data/media yang tidak lagi dipakai dokumen/logo (mis. sisa upload lama).
function cleanOrphans() {
  let files;
  try { files = fs.readdirSync(MEDIA_DIR); } catch (e) { return; }
  const keep = new Set();
  for (const d of state.docs) { if (d.src) keep.add(d.src); if (d.file) keep.add(d.file); }
  for (const k of Engine.LOGO_SLOTS) { const a = state.logos[k]; if (a) { keep.add(a.src); keep.add(a.file); } }
  let n = 0;
  for (const f of files) {
    if (keep.has(f) || f.startsWith('.')) continue;
    try { fs.unlinkSync(path.join(MEDIA_DIR, f)); n++; } catch (e) { /* abaikan */ }
  }
  if (n) console.log(`[dokumen] ${n} file lama yang tidak dipakai dihapus dari data/media`);
}

function exec(action, params, from) {
  const p = params && typeof params === 'object' ? params : {};
  const r = Engine.exec(state, action, p, from, { now: Date.now(), extra: SERVER_ACTIONS });
  if (!r.ok) return { ok: false, error: r.error };
  broadcast();
  scheduleSave();
  for (const d of r.removedDocs) removeAssetFiles(d);
  if (isExternal(r.name)) {
    const extra = r.name === 'message' ? ' "' + state.message.text + '"' : '';
    console.log(`[${new Date().toLocaleTimeString('id-ID')}] ${from.padEnd(4)} → ${r.name}${extra}`);
    bridgeForward(r.name, p, r.adjustMs);
  }
  return r.data ? { ok: true, data: r.data } : { ok: true };
}

// ───────────────────────────── Real-time (SSE) ─────────────────────────────

const clients = new Set();
const shares = new Map();   // sid → { sid, name }  (share layar yang aktif)
const devices = new Map();  // sid → [nama kamera]    (kamera di komputer layar)
function sendSig(to, msg) {
  let n = 0;
  for (const c of clients) if (c.sid === to) { c.res.write('event: sig\ndata: ' + JSON.stringify(msg) + '\n\n'); n++; }
  return n;
}

function clientCounts() {
  const c = { display: 0, controller: 0, remote: 0 };
  for (const x of clients) if (c[x.role] !== undefined) c[x.role]++;
  return c;
}

function publicState() {
  const b = state.bridge;
  return {
    rev: state.rev,
    rundown: state.rundown,
    currentId: state.currentId,
    timer: state.timer,
    message: state.message,
    presets: state.presets,
    display: state.display,
    docs: state.docs.map(d => Object.assign({
      id: d.id, name: d.name, kind: d.kind, file: d.file, mime: d.mime, pages: d.pages,
      size: d.size, status: d.status, error: d.error,
    }, d.kind === 'text' ? { text: d.text } : {})),
    media: state.media,
    logos: {
      event: state.logos.event && { id: state.logos.event.id, file: state.logos.event.file, mime: state.logos.event.mime, size: state.logos.event.size },
      team: state.logos.team && { id: state.logos.team.id, file: state.logos.team.file, mime: state.logos.team.mime, size: state.logos.team.size },
    },
    sync: { linkSet: !!state.sync.link, room: linkRoom(state.sync.link), busy: onlineBusy },
    video: state.video,
    shares: [...shares.values()].map(x => ({ id: x.sid, name: x.name })),
    devices: [...new Set([...devices.values()].flat())],
    access: { key: secure.key },
    account: { app: APP, email: secure.login ? secure.login.email : '', loggedIn: loggedIn() },
    bridge: {
      enabled: b.enabled, roomId: b.roomId, apiKeySet: !!b.apiKey,
      status: bridgeStatus.state, statusText: bridgeStatus.text, statusAt: bridgeStatus.at,
    },
    serverTz: SERVER_TZ,
    serverNow: Date.now(),
    clients: clientCounts(),
    pin: !!PIN,
    version: VERSION,
  };
}

let broadcastQueued = false;
function broadcast() {
  // Gabungkan beberapa perubahan dalam satu tick menjadi satu kiriman.
  if (broadcastQueued) return;
  broadcastQueued = true;
  process.nextTick(() => {
    broadcastQueued = false;
    const payload = 'data: ' + JSON.stringify(publicState()) + '\n\n';
    for (const c of clients) c.res.write(payload);
  });
}

function handleSse(req, res, u) {
  const role = ['display', 'controller', 'remote', 'preview'].includes(u.searchParams.get('role'))
    ? u.searchParams.get('role') : 'other';
  req.socket.setNoDelay(true);
  req.socket.setTimeout(0);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });
  res.write('retry: 1500\n\n');
  const sid = /^[a-z0-9]{6,32}$/.test(u.searchParams.get('sid') || '') ? u.searchParams.get('sid') : '';
  const c = { res, role, sid, local: isLocalReq(req) };
  clients.add(c);
  broadcast();
  req.on('close', () => {
    clients.delete(c);
    if (sid && ![...clients].some(x => x.sid === sid)) { shares.delete(sid); devices.delete(sid); }
    broadcast();
  });
}

setInterval(() => {
  const ping = 'event: ping\ndata: ' + Date.now() + '\n\n';
  for (const c of clients) c.res.write(ping);
}, 10000).unref();

// ───────────────────────────── Integrasi stagetimer.io ─────────────────────────────

let bridgeStatus = state.bridge.enabled
  ? { state: 'idle', text: 'Aktif — menunggu perintah', at: 0 }
  : { state: 'off', text: '', at: 0 };
let bridgeQueue = Promise.resolve();

function setBridgeStatus(st, text, silent) {
  bridgeStatus = { state: st, text, at: Date.now() };
  if (!silent) broadcast();
}
const bridgeReady = () => state.bridge.enabled && state.bridge.roomId && state.bridge.apiKey;

async function stCall(endpoint, params) {
  const b = state.bridge;
  const qs = new URLSearchParams(Object.assign({ room_id: b.roomId }, params || {}));
  const r = await fetch(`https://api.stagetimer.io/v1/${endpoint}?${qs}`, {
    headers: { Authorization: 'Bearer ' + b.apiKey },
    signal: AbortSignal.timeout(6000),
  });
  let j = {};
  try { j = await r.json(); } catch (e) { /* abaikan */ }
  if (!r.ok || j.ok === false) throw new Error((j && j.message) || 'HTTP ' + r.status);
  return j;
}

function bridgeRun(label, fn) {
  bridgeQueue = bridgeQueue
    .then(fn)
    .then(() => setBridgeStatus('ok', 'Terkirim: ' + label),
      e => { setBridgeStatus('error', label + ' gagal — ' + e.message); console.warn('[stagetimer.io]', label, e.message); });
}

const msgRef = () => (state.bridge.messageId ? { message_id: state.bridge.messageId } : { index: '1' });

async function stShowMessage(text, color) {
  const params = { text, color: ['green', 'red'].includes(color) ? color : 'white', bold: 'true' };
  try {
    await stCall('update_message', Object.assign({}, msgRef(), params));
  } catch (e) {
    // Room belum punya pesan → buat satu, lalu pakai seterusnya.
    const j = await stCall('create_message', params);
    state.bridge.messageId = (j.data && j.data._id) || '';
    scheduleSave();
  }
  await stCall('show_message', msgRef());
}

function bridgeForward(action, p, adjustMs) {
  if (!bridgeReady()) return;
  const idx = String(Engine.curIndex(state) + 1);
  const running = state.timer.running;
  const m = state.message;
  const calls = [];
  switch (action) {
    case 'start': case 'go': calls.push(hasTarget(p) ? ['start_timer', { index: idx }] : ['start']); break;
    case 'pause': calls.push(['stop']); break;
    case 'toggle': calls.push([running ? 'start' : 'stop']); break;
    case 'reset': calls.push(['reset', running ? { autostart: 'true' } : {}]); break;
    case 'next': case 'prev': case 'load':
      calls.push(['select_timer', { index: idx }]);
      if (running) calls.push(['start']);
      break;
    case 'set': calls.push(['reset']); break;
    case 'add': calls.push(['add_time', { milliseconds: String(adjustMs) }]); break;
    case 'sub': calls.push(['subtract_time', { milliseconds: String(adjustMs) }]); break;
    case 'message': return bridgeRun('pesan', () => stShowMessage(m.text, m.color));
    case 'message_toggle':
      if (m.visible) return bridgeRun('pesan', () => stShowMessage(m.text, m.color));
      calls.push(['hide_message', msgRef()]);
      break;
    case 'message_hide': case 'message_clear': calls.push(['hide_message', msgRef()]); break;
    case 'flash': calls.push(['start_flashing', { count: String(state.display.flashCount) }]); break;
    case 'blackout': calls.push([state.display.blackout ? 'enable_blackout' : 'disable_blackout']); break;
    default: return;
  }
  bridgeRun(action, async () => { for (const [ep, q] of calls) await stCall(ep, q); });
}

function bridgeTest() {
  const b = state.bridge;
  if (!b.roomId || !b.apiKey) { setBridgeStatus('error', 'Isi Room ID dan API key terlebih dulu', true); return; }
  setBridgeStatus('idle', 'Menguji koneksi…', true);
  bridgeQueue = bridgeQueue
    .then(() => stCall('test_auth'))
    .then(() => setBridgeStatus('ok', 'Terhubung ke room ' + b.roomId),
      e => setBridgeStatus('error', 'Gagal — ' + e.message));
}

// ───────────────────────────── OSC (QLab) ─────────────────────────────

// Urutan argumen OSC → nama parameter
const POSITIONAL = {
  start: ['index'], go: ['index'], load: ['index'],
  next: ['autostart'], prev: ['autostart'], reset: ['autostart'],
  add: ['seconds'], sub: ['seconds'], set: ['time'],
  message: ['text', 'color'], message_toggle: [],
  flash: ['count'], blackout: ['on'], onair: ['on'],
  theme: ['value'], brightness: ['value'], view: ['value'],
  doc_show: ['index', 'page'], doc_select: ['index'], doc_page: ['page'], doc_pip: ['on'],
  video_layout: ['value'],
};

function readOscString(buf, off) {
  let end = buf.indexOf(0, off);
  if (end === -1) end = buf.length;
  return [buf.toString('utf8', off, end), (end + 4) & ~3];
}

function parseOsc(buf) {
  if (buf.length >= 16 && buf.toString('ascii', 0, 8) === '#bundle\0') {
    const out = [];
    let off = 16;
    while (off + 4 <= buf.length) {
      const size = buf.readInt32BE(off);
      off += 4;
      if (size <= 0 || off + size > buf.length) break;
      out.push(...parseOsc(buf.subarray(off, off + size)));
      off += size;
    }
    return out;
  }
  let [address, off] = readOscString(buf, 0);
  const args = [];
  if (off < buf.length && buf[off] === 0x2c) {
    let tags;
    [tags, off] = readOscString(buf, off);
    for (const t of tags.slice(1)) {
      switch (t) {
        case 'i': args.push(buf.readInt32BE(off)); off += 4; break;
        case 'f': args.push(Math.round(buf.readFloatBE(off) * 1000) / 1000); off += 4; break;
        case 'd': args.push(buf.readDoubleBE(off)); off += 8; break;
        case 'h': args.push(Number(buf.readBigInt64BE(off))); off += 8; break;
        case 's': case 'S': { let s; [s, off] = readOscString(buf, off); args.push(s); break; }
        case 'c': args.push(String.fromCharCode(buf.readInt32BE(off))); off += 4; break;
        case 'b': { const n = buf.readInt32BE(off); off += 4 + Math.ceil(n / 4) * 4; break; }
        case 't': off += 8; break;
        case 'r': case 'm': off += 4; break;
        case 'T': args.push(true); break;
        case 'F': args.push(false); break;
        default: break; // N, I, [, ]
      }
    }
  }
  return [{ address, args }];
}

// Pesan teks polos (QLab "UDP/Plain text", netcat, dll): "/timer/start 2" atau "/message WRAP UP"
function parseText(buf) {
  const text = buf.toString('utf8').trim();
  if (!text) return [];
  return text.split(/\r?\n/).filter(Boolean).map(line => {
    const m = /^(\S+)\s*([\s\S]*)$/.exec(line.trim());
    const address = m[1];
    const rest = m[2].trim();
    const unq = s => s.replace(/^"(.*)"$/, '$1');
    const args = !rest ? [] : normalizeAction(address) === 'message' ? [unq(rest)] : rest.split(/\s+/).map(unq);
    return { address, args };
  });
}

function startOsc() {
  const sock = dgram.createSocket('udp4');
  sock.on('message', (buf, rinfo) => {
    let msgs;
    try { msgs = buf.includes(0) ? parseOsc(buf) : parseText(buf); } catch (e) {
      console.warn('[OSC] paket tidak valid dari', rinfo.address);
      return;
    }
    for (const { address, args } of msgs) {
      const action = normalizeAction(address);
      if (!isExternal(action)) { console.warn(`[OSC] alamat tidak dikenal: ${address}`); continue; }
      const p = {};
      (POSITIONAL[action] || []).forEach((n, i) => { if (args[i] !== undefined && args[i] !== null) p[n] = args[i]; });
      const r = exec(action, p, 'OSC');
      if (!r.ok) console.warn(`[OSC] ${address}: ${r.error}`);
    }
  });
  sock.on('error', e => console.warn(`[OSC] port UDP ${OSC_PORT} tidak bisa dipakai (${e.code || e.message}). Trigger QLab via OSC nonaktif; HTTP tetap jalan.`));
  sock.bind(OSC_PORT);
}

// ───────────────────────────── HTTP ─────────────────────────────

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};
const ROUTES = {
  '/': 'index.html',
  '/controller': 'controller.html', '/foh': 'controller.html',
  '/display': 'display.html', '/layar': 'display.html',
  '/hp': 'hp.html', '/remote': 'hp.html',
  '/share': 'share.html', '/app-login-done': 'app-login-done.html',
};
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Pin, X-Key',
  'Access-Control-Allow-Private-Network': 'true',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS));
  res.end(body);
}

function lanIps() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push({ name, address: a.address });
    }
  }
  const rank = ip => (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : /^169\.254\./.test(ip) ? 9 : 5);
  out.sort((a, b) => rank(a.address) - rank(b.address) || a.name.localeCompare(b.name));
  return out.map(x => x.address);
}

function statusJson() {
  const t = Date.now();
  const v = Core.computeView(state, t, Core.effectiveTz(Object.assign({ serverTz: SERVER_TZ }, state)));
  const timer = v.timer || {};
  return {
    ok: true,
    now: t,
    index: v.index + 1,
    count: v.count,
    title: timer.title || null,
    speaker: timer.speaker || null,
    mode: timer.mode || null,
    running: v.running,
    display: v.text,
    phase: v.phase,
    remaining_ms: Math.round(v.remaining),
    elapsed_ms: Math.round(v.elapsed),
    total_ms: v.total,
    next: v.next ? v.next.title : null,
    message: state.message.visible ? state.message.text : null,
    blackout: state.display.blackout,
    on_air: state.display.onAir,
    theme: state.display.theme,
    brightness: state.display.brightness,
  };
}

function authorized(req, q) {
  if (!PIN) return true;
  return String(req.headers['x-pin'] || q.pin || '') === PIN;
}

function readBody(req, limit = 100 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('Data terlalu besar')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleApi(req, res, u, pathname) {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
  const q = Object.fromEntries(u.searchParams);
  const sub = pathname.slice(5).replace(/\/+$/, '');

  if (sub === 'time') return sendJson(res, 200, { now: Date.now() });
  if (sub.startsWith('app/')) return handleAppApi(req, res, q, sub);
  const g = gate(req, q);
  if (g) return sendJson(res, g.code, { ok: false, error: g.error, login: !!g.login, key: !!g.key });
  if (sub === 'status') return sendJson(res, 200, statusJson());
  if (sub === 'state') return sendJson(res, 200, publicState());
  if (sub === 'info') {
    return sendJson(res, 200, {
      ips: lanIps(), port: PORT, oscPort: OSC_PORT, pin: !!PIN, serverTz: SERVER_TZ, version: VERSION,
      converter: converterInfo(),
    });
  }

  if (!authorized(req, q)) return sendJson(res, 401, { ok: false, error: 'PIN salah atau belum diisi' });

  if (sub === 'upload') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Gunakan POST' });
    return handleUpload(req, res, q);
  }

  // Sinyal WebRTC (share layar lewat jaringan) & daftar kamera
  if (sub === 'sig' || sub === 'share' || sub === 'devices') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Gunakan POST' });
    let body = {};
    try { body = JSON.parse((await readBody(req, 256 * 1024)) || '{}'); } catch (e) { return sendJson(res, 400, { ok: false, error: 'JSON tidak valid' }); }
    const sid = String(body.sid || '');
    if (sub === 'sig') {
      const to = String(body.to || '');
      if (!/^[a-z0-9]{6,32}$/.test(to) || !body.msg || typeof body.msg !== 'object') return sendJson(res, 400, { ok: false, error: 'Data sinyal tidak valid' });
      return sendJson(res, 200, { ok: true, delivered: sendSig(to, body.msg) });
    }
    if (!/^[a-z0-9]{6,32}$/.test(sid)) return sendJson(res, 400, { ok: false, error: 'sid tidak valid' });
    if (sub === 'share') {
      if (body.on) shares.set(sid, { sid, name: str(body.name || 'Laptop', 60) });
      else shares.delete(sid);
    } else {
      devices.set(sid, (Array.isArray(body.cams) ? body.cams : []).slice(0, 20).map(c => str(c, 120)).filter(Boolean));
    }
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  if (sub === 'online/pull' || sub === 'online/push') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Gunakan POST' });
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* abaikan */ }
    if (onlineBusy) return sendJson(res, 409, { ok: false, error: 'Masih memproses sinkron sebelumnya…' });
    const link = String(body.link || '').trim() || state.sync.link;
    onlineBusy = true;
    broadcast();
    try {
      const data = sub === 'online/pull' ? await onlinePull(link) : await onlinePush(link);
      return sendJson(res, 200, { ok: true, data });
    } catch (e) {
      console.warn('[online]', e.message);
      return sendJson(res, 400, { ok: false, error: e.message });
    } finally {
      onlineBusy = false;
      broadcast();
    }
  }

  if (sub === 'action') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Gunakan POST' });
    let body;
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) {
      return sendJson(res, 400, { ok: false, error: 'Data JSON tidak valid' });
    }
    const from = ['FOH', 'HP'].includes(body.from) ? body.from : 'API';
    const r = exec(body.action, body.params || {}, from);
    return sendJson(res, r.ok ? 200 : 400, r);
  }

  // Jalan pintas untuk QLab Script Cue, Bitfocus Companion, Stream Deck, dsb:
  //   GET /api/start   /api/message?text=WRAP%20UP&color=red   /api/message/hide
  const action = normalizeAction(sub);
  if (!isExternal(action)) return sendJson(res, 404, { ok: false, error: 'Perintah tidak dikenal: ' + sub });
  if (req.method === 'POST' && /json/.test(req.headers['content-type'] || '')) {
    try { Object.assign(q, JSON.parse((await readBody(req)) || '{}')); } catch (e) { /* abaikan */ }
  }
  const r = exec(action, q, 'API');
  return sendJson(res, r.ok ? 200 : 400, Object.assign(r, { status: statusJson() }));
}

// ───────────────────────────── Dokumen: upload & konversi ─────────────────────────────

function commit() { state.rev++; broadcast(); scheduleSave(); }

// ───────────────────────────── Login Google untuk server lokal / aplikasi desktop ─────────────────────────────
// Browser biasa membuka situs online → login Google → kembali ke http://127.0.0.1:PORT/app-login-done
// membawa refresh token. Server menukarnya dengan ID token untuk mengecek daftar kru & sinkron.
let fbCfg = null, tokCache = null, loginNonce = null;
async function firebaseCfg() {
  if (fbCfg) return fbCfg;
  const r = await fetch(ONLINE + '/__/firebase/init.json', { signal: AbortSignal.timeout(15000) });
  const j = await r.json();
  if (!j || !j.apiKey) throw new Error('Konfigurasi online tidak ditemukan');
  fbCfg = { apiKey: j.apiKey, db: EMU ? 'http://127.0.0.1:9000' : (j.databaseURL || `https://${j.projectId}-default-rtdb.asia-southeast1.firebasedatabase.app`) };
  return fbCfg;
}
async function exchange(rt) {
  const cfg = await firebaseCfg();
  const base = EMU ? 'http://127.0.0.1:9099/securetoken.googleapis.com' : 'https://securetoken.googleapis.com';
  const r = await fetch(`${base}/v1/token?key=${encodeURIComponent(cfg.apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt }), signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id_token) { const e = new Error('Sesi login tidak berlaku lagi — masuk ulang'); e.denied = r.status === 400; throw e; }
  const payload = JSON.parse(Buffer.from(j.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  return { idToken: j.id_token, refreshToken: j.refresh_token || rt, email: String(payload.email || '').toLowerCase(), verified: !!payload.email_verified, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
}
async function checkAllowed(t) {
  const cfg = await firebaseCfg();
  const k = t.email.replace(/\./g, ',');
  const q = `auth=${encodeURIComponent(t.idToken)}${EMU ? '&ns=matador-stage-timer-default-rtdb' : ''}`;
  const get = p => fetch(`${cfg.db}/${p}/${encodeURIComponent(k)}.json?${q}`, { signal: AbortSignal.timeout(15000) }).then(r => (r.ok ? r.json() : null));
  const [adm, al] = await Promise.all([get('admins'), get('allow')]);
  return adm === true || !!al;
}
async function verifyLogin(rt) {
  const t = await exchange(rt);
  if (!t.verified || !t.email) throw new Error('Email akun Google belum terverifikasi');
  if (!(await checkAllowed(t))) { const e = new Error(`${t.email} belum terdaftar sebagai kru — minta admin menambahkan di Pengaturan → Akses kru`); e.denied = true; throw e; }
  secure.login = { email: t.email, rt: t.refreshToken, verifiedAt: Date.now() };
  tokCache = { token: t.idToken, exp: t.exp };
  saveSecure();
  return t.email;
}
async function idToken() {
  if (!secure.login) return '';
  if (tokCache && tokCache.exp - Date.now() > 120000) return tokCache.token;
  const t = await exchange(secure.login.rt);
  secure.login.rt = t.refreshToken;
  tokCache = { token: t.idToken, exp: t.exp };
  return t.idToken;
}
function recheckLogin() {
  if (!secure.login) return;
  verifyLogin(secure.login.rt).then(() => broadcast(), e => {
    if (e.denied) { console.warn('[login]', e.message); secure.login = null; tokCache = null; saveSecure(); broadcast(); }
  });
}

async function handleAppApi(req, res, q, sub) {
  const local = isLocalReq(req);
  if (sub === 'app/status') {
    return sendJson(res, 200, {
      ok: true, app: APP, local, online: ONLINE, needLogin: needLogin(), loggedIn: loggedIn(),
      email: local && secure.login ? secure.login.email : '', keyOk: keyOk(req, q), key: local ? secure.key : undefined,
    });
  }
  if (!local) return sendJson(res, 403, { ok: false, error: 'Hanya dari komputer FOH' });
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Gunakan POST' });
  if (sub === 'app/login-start') {
    loginNonce = { n: randomKey(20), at: Date.now() };
    return sendJson(res, 200, { ok: true, url: `${ONLINE}/app-login#port=${PORT}&n=${loginNonce.n}` });
  }
  if (sub === 'app/login-finish') {
    let body = {};
    try { body = JSON.parse((await readBody(req, 16 * 1024)) || '{}'); } catch (e) { /* abaikan */ }
    if (!loginNonce || body.n !== loginNonce.n || Date.now() - loginNonce.at > 15 * 60000) return sendJson(res, 400, { ok: false, error: 'Permintaan login kedaluwarsa — ulangi dari aplikasi' });
    loginNonce = null;
    try {
      const email = await verifyLogin(String(body.rt || ''));
      broadcast();
      return sendJson(res, 200, { ok: true, email });
    } catch (e) { return sendJson(res, 403, { ok: false, error: e.message }); }
  }
  if (sub === 'app/rekey') {
    secure.key = randomKey(24); saveSecure();
    // Putuskan perangkat jaringan yang memakai kunci lama; mereka harus dibuka ulang dengan link baru.
    for (const c of [...clients]) if (!c.local) { try { c.res.end(); } catch (e) { /* abaikan */ } }
    broadcast();
    return sendJson(res, 200, { ok: true, key: secure.key });
  }
  if (sub === 'app/logout') {
    secure.login = null; tokCache = null; saveSecure(); broadcast();
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 404, { ok: false, error: 'Tidak dikenal' });
}

// ───────────────────────────── Sinkron dengan versi online (Firebase) ─────────────────────────────
// Untuk venue tanpa internet: siapkan show di versi online, lalu "Ambil" ke server ini sebelum show.
// Sebaliknya "Kirim" menyalin isi server ini ke ruang online.

let onlineBusy = false;
const CLOUD_CHUNK = 600 * 1024;
const CLOUD_MAX = 25 * 1024 * 1024;
const EXT_BY_MIME = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

function parseRoomLink(link) {
  let u;
  try { u = new URL(String(link || '').trim()); } catch (e) { throw new Error('Tempel link controller dari versi online (https://…/controller#r=…&k=…)'); }
  if (u.protocol !== 'https:' && !(EMU && /^(localhost|127\.0\.0\.1)$/.test(u.hostname))) throw new Error('Link versi online harus diawali https://');
  const h = new URLSearchParams(u.hash.replace(/^#/, ''));
  const room = String(h.get('r') || u.searchParams.get('r') || '').toLowerCase();
  const key = String(h.get('k') || u.searchParams.get('k') || '').toLowerCase();
  if (!/^[a-z0-9]{8,32}$/.test(room)) throw new Error('Link tidak memuat ID ruang');
  return { origin: u.origin, room, key: /^[a-z0-9]{16,64}$/.test(key) ? key : '' };
}
function linkRoom(link) { try { return link ? parseRoomLink(link).room : ''; } catch (e) { return ''; } }

async function onlineDb(origin) {
  if (EMU) return 'http://127.0.0.1:9000';
  let j;
  try {
    const r = await fetch(origin + '/__/firebase/init.json', { signal: AbortSignal.timeout(15000) });
    j = await r.json();
  } catch (e) {
    throw new Error('Tidak bisa menghubungi versi online — cek koneksi internet laptop ini');
  }
  const db = j && (j.databaseURL || (j.projectId && `https://${j.projectId}-default-rtdb.asia-southeast1.firebasedatabase.app`));
  if (!db || !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(firebasedatabase\.app|firebaseio\.com)$/.test(db)) throw new Error('Alamat database versi online tidak dikenali');
  return db;
}

async function rtdb(db, method, p, body, query) {
  const qs = new URLSearchParams(query || '');
  const tok = await idToken();
  if (!tok) throw new Error('Masuk dengan akun Google kru dulu (Pengaturan → Offline & online → Masuk dengan Google)');
  qs.set('auth', tok);
  if (EMU) qs.set('ns', 'matador-stage-timer-default-rtdb');
  const r = await fetch(`${db}/${p}.json?${qs}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120000),
  });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch (e) { /* abaikan */ }
  if (!r.ok) throw new Error(r.status === 401 ? 'Ditolak database online — akun belum diizinkan atau kunci ruang salah' : (j && j.error) || 'HTTP ' + r.status);
  return j;
}

async function onlinePull(link) {
  const L = parseRoomLink(link);
  const db = await onlineDb(L.origin);
  const raw = await rtdb(db, 'GET', `rooms/${L.room}/s`);
  if (!raw) throw new Error('Ruang online tidak ditemukan (mungkin sudah dihapus)');
  const cs = Engine.normalize(raw, { cloud: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });

  const download = async (asset, kind, prefix) => {
    const parts = Engine.toArray(await rtdb(db, 'GET', `rooms/${L.room}/f/${asset.file || asset.id}`)) || [];
    if (!parts.length) throw new Error('file kosong');
    const buf = Buffer.concat(parts.map(b => Buffer.from(String(b), 'base64')));
    const file = `${prefix}${uid()}.${EXT_BY_MIME[asset.mime] || (kind === 'pdf' ? 'pdf' : 'png')}`;
    fs.writeFileSync(path.join(MEDIA_DIR, file), buf);
    return { file, size: buf.length };
  };

  const docs = [];
  const skipped = [];
  for (const d of cs.docs) {
    if (d.kind === 'text') { docs.push(d); continue; }
    try {
      const f = await download(d, d.kind, '');
      docs.push(Object.assign({}, d, { src: f.file, file: f.file, size: f.size, chunks: 0, status: 'ready', error: '' }));
    } catch (e) { skipped.push(d.name); }
  }
  const logos = { event: null, team: null };
  for (const k of Engine.LOGO_SLOTS) {
    const a = cs.logos[k];
    if (!a) continue;
    try {
      const f = await download(a, 'image', 'logo-');
      logos[k] = { id: a.id, file: f.file, src: f.file, mime: a.mime, size: f.size, chunks: 0 };
    } catch (e) { skipped.push('logo ' + k); }
  }

  Object.assign(state, {
    rundown: cs.rundown, currentId: cs.currentId, presets: cs.presets, docs, logos,
    timer: { running: false, startedAt: 0, elapsed: 0, adjust: 0 },
    message: Object.assign(cs.message, { visible: false }),
    media: Object.assign(cs.media, { visible: false }),
    display: Object.assign(cs.display, { flashAt: 0, flashCount: 0, blackout: false }),
  });
  state.sync.link = String(link).trim();
  commit();
  cleanOrphans();
  console.log(`[online] diambil dari ruang ${L.room}: ${cs.rundown.length} timer, ${docs.length} dokumen`);
  return { room: L.room, timers: cs.rundown.length, docs: docs.length, skipped };
}

async function onlinePush(link) {
  const L = parseRoomLink(link);
  if (!L.key) throw new Error('Pakai link CONTROLLER (yang memuat kunci k=…), bukan link layar');
  const db = await onlineDb(L.origin);
  const R = L.room;
  if (!(await rtdb(db, 'GET', `rooms/${R}/s`, undefined, 'shallow=true'))) throw new Error('Ruang online tidak ditemukan');
  const proof = () => ({ k: L.key, t: { '.sv': 'timestamp' } });
  const before = Object.keys((await rtdb(db, 'GET', `rooms/${R}/f`, undefined, 'shallow=true')) || {});

  const upload = async (file) => {
    const buf = fs.readFileSync(path.join(MEDIA_DIR, path.basename(file)));
    if (buf.length > CLOUD_MAX) throw new Error('terlalu besar');
    const id = uid() + uid();
    const n = Math.ceil(buf.length / CLOUD_CHUNK);
    for (let i = 0; i < n; i++) {
      await rtdb(db, 'PATCH', '', {
        [`rooms/${R}/f/${id}/${i}`]: buf.subarray(i * CLOUD_CHUNK, (i + 1) * CLOUD_CHUNK).toString('base64'),
        [`proof/${R}`]: proof(),
      });
    }
    return { id, n, size: buf.length };
  };

  const docs = [];
  const skipped = [];
  for (const d of state.docs) {
    if (d.kind === 'text') { docs.push(d); continue; }
    if (d.status !== 'ready' || !d.file) { skipped.push(d.name); continue; }
    try {
      const u = await upload(d.file);
      docs.push(Object.assign({}, d, { src: u.id, file: u.id, size: u.size, chunks: u.n,
        mime: d.mime || (d.kind === 'pdf' ? 'application/pdf' : LOGO_MIME[path.extname(d.file).slice(1).toLowerCase()] || 'image/png') }));
    } catch (e) { skipped.push(d.name); }
  }
  const logos = { event: null, team: null };
  for (const k of Engine.LOGO_SLOTS) {
    const a = state.logos[k];
    if (!a) continue;
    try {
      const u = await upload(a.file);
      logos[k] = { id: u.id, file: u.id, src: u.id, mime: a.mime, size: u.size, chunks: u.n };
    } catch (e) { skipped.push('logo ' + k); }
  }

  const cs = JSON.parse(JSON.stringify(state));
  delete cs.bridge;
  delete cs.sync;
  cs.docs = docs;
  cs.logos = logos;
  const upd = { [`rooms/${R}/s`]: cs, [`proof/${R}`]: proof() };
  for (const id of before) upd[`rooms/${R}/f/${id}`] = null; // file lama ruang online diganti
  await rtdb(db, 'PATCH', '', upd);
  state.sync.link = String(link).trim();
  scheduleSave();
  console.log(`[online] dikirim ke ruang ${R}: ${state.rundown.length} timer, ${docs.length} dokumen`);
  return { room: R, timers: state.rundown.length, docs: docs.length, skipped };
}

const LOGO_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

function readBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('File terlalu besar')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleLogoUpload(req, res, q, ext) {
  const slot = Engine.LOGO_SLOTS.includes(q.slot) ? q.slot : null;
  if (!slot) { req.resume(); return sendJson(res, 400, { ok: false, error: 'Slot logo tidak valid' }); }
  if (!LOGO_MIME[ext]) { req.resume(); return sendJson(res, 400, { ok: false, error: 'Logo harus berupa gambar PNG / JPG / WebP' }); }
  let buf;
  try { buf = await readBuffer(req, 8 * 1024 * 1024); } catch (e) { return sendJson(res, 413, { ok: false, error: 'Logo terlalu besar (maks 8 MB)' }); }
  if (!buf.length) return sendJson(res, 400, { ok: false, error: 'File kosong' });
  const id = uid();
  const file = `logo-${id}.${ext}`;
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.writeFileSync(path.join(MEDIA_DIR, file), buf);
  const old = state.logos[slot];
  state.logos[slot] = { id, file, src: file, mime: LOGO_MIME[ext], size: buf.length, chunks: 0 };
  if (old) removeAssetFiles(old);
  commit();
  return sendJson(res, 200, { ok: true, data: { id } });
}

function handleUpload(req, res, q) {
  const name = path.basename(str(q.name || 'dokumen', 120).trim()) || 'dokumen';
  const ext = path.extname(name).slice(1).toLowerCase();
  if (q.purpose === 'logo') return handleLogoUpload(req, res, q, ext);
  const kind = DOC_KIND[ext] || (OFFICE_EXT.includes(ext) ? 'office' : null);
  if (!kind) {
    req.resume();
    return sendJson(res, 400, { ok: false, error: 'Format belum didukung. Pakai PDF, PowerPoint, Word, Excel, atau gambar (JPG/PNG).' });
  }
  const declared = parseInt(req.headers['content-length'], 10);
  if (declared > MAX_UPLOAD) { req.resume(); return sendJson(res, 413, { ok: false, error: 'File terlalu besar (maks 300 MB)' }); }

  const id = uid();
  const src = id + '.' + ext;
  const dest = path.join(MEDIA_DIR, src);
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const out = fs.createWriteStream(dest);
  let size = 0;
  let failed = false;
  const fail = (code, msg) => {
    if (failed) return;
    failed = true;
    out.destroy();
    fs.unlink(dest, () => {});
    sendJson(res, code, { ok: false, error: msg });
  };
  req.on('data', c => { size += c.length; if (size > MAX_UPLOAD) { fail(413, 'File terlalu besar (maks 300 MB)'); req.destroy(); } });
  req.on('error', () => fail(400, 'Upload terputus'));
  out.on('error', e => fail(500, 'Gagal menyimpan file: ' + e.message));
  out.on('finish', () => {
    if (failed) return;
    if (!size) { fail(400, 'File kosong'); return; }
    const doc = {
      id, name, kind: kind === 'image' ? 'image' : 'pdf', src,
      file: kind === 'office' ? '' : src, pages: kind === 'image' ? 1 : 0, size, at: Date.now(),
      status: kind === 'office' ? 'converting' : 'ready', error: '',
    };
    state.docs.push(doc);
    commit();
    console.log(`[dokumen] upload "${name}" (${(size / 1048576).toFixed(1)} MB)`);
    if (kind === 'office') convertOffice(doc, ext);
    sendJson(res, 200, { ok: true, data: { id } });
  });
  req.pipe(out);
}

function findSoffice() {
  const candidates = [
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/opt/homebrew/bin/soffice', '/usr/local/bin/soffice', '/usr/bin/soffice', '/usr/bin/libreoffice', '/snap/bin/libreoffice',
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
  ];
  return candidates.find(f => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } }) || null;
}

function converterInfo() {
  if (findSoffice()) return 'LibreOffice';
  if (process.platform === 'darwin') {
    const apps = ['Keynote', 'Pages', 'Numbers'].filter(a => fs.existsSync(`/Applications/${a}.app`));
    if (apps.length) return apps.join(', ');
  }
  return '';
}

function convertOffice(doc, ext) {
  const srcPath = path.join(MEDIA_DIR, doc.src);
  const pdfName = doc.id + '.pdf';
  const outPath = path.join(MEDIA_DIR, pdfName);
  const finish = err => {
    const d = state.docs.find(x => x.id === doc.id);
    if (!d) return; // sudah dihapus
    if (!err && fs.existsSync(outPath)) {
      d.file = pdfName; d.status = 'ready'; d.error = '';
      console.log(`[dokumen] "${d.name}" siap (dikonversi ke PDF)`);
    } else {
      d.status = 'error';
      d.error = err ? err.message : 'Konversi gagal';
      console.warn(`[dokumen] "${d.name}": ${d.error}`);
    }
    commit();
  };

  const soffice = findSoffice();
  if (soffice) {
    const profile = pathToFileURL(path.join(os.tmpdir(), 'stagetimer-libreoffice')).href;
    execFile(soffice, ['-env:UserInstallation=' + profile, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', MEDIA_DIR, srcPath],
      { timeout: 180000 }, e => finish(e ? new Error('LibreOffice gagal mengonversi file ini') : null));
    return;
  }
  const app = process.platform === 'darwin' && IWORK_APP[ext] && fs.existsSync(`/Applications/${IWORK_APP[ext]}.app`) ? IWORK_APP[ext] : null;
  if (app) {
    const script = [
      `set inFile to POSIX file ${JSON.stringify(srcPath)}`,
      `set outFile to POSIX file ${JSON.stringify(outPath)}`,
      `tell application "${app}"`,
      '  set theDoc to open inFile',
      '  delay 1',
      '  export theDoc to outFile as PDF',
      '  close theDoc saving no',
      'end tell',
    ].join('\n');
    execFile('osascript', ['-e', script], { timeout: 180000 },
      e => finish(e ? new Error(`${app} gagal mengonversi (${String(e.message).split('\n').pop().slice(0, 120)})`) : null));
    return;
  }
  finish(new Error('Butuh LibreOffice (gratis) untuk konversi otomatis — atau simpan sebagai PDF lalu upload ulang.'));
}

function serveMedia(req, res, pathname) {
  const file = path.basename(pathname);
  const full = path.join(MEDIA_DIR, file);
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'private, max-age=86400',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(full).pipe(res);
  });
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const file = ROUTES[clean] || clean.replace(/^\/+/, '');
  const full = path.resolve(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(404); res.end('Not found'); return; }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Halaman tidak ditemukan');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(full).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  let u;
  let pathname;
  try {
    u = new URL(req.url, 'http://localhost');
    pathname = decodeURIComponent(u.pathname);
  } catch (e) {
    res.writeHead(400); res.end('Bad request'); return;
  }
  if (pathname === '/events' || pathname.startsWith('/media/')) {
    const g = gate(req, Object.fromEntries(u.searchParams));
    if (g) return sendJson(res, g.code, { ok: false, error: g.error, login: !!g.login, key: !!g.key });
  }
  if (pathname === '/events') return handleSse(req, res, u);
  if (pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  // Browser mengecek alamat ini untuk memilih mode; jawaban tanpa projectId = mode lokal.
  if (pathname === '/__/firebase/init.json') return sendJson(res, 200, { local: true });
  if (pathname.startsWith('/media/')) return serveMedia(req, res, pathname);
  if (pathname.startsWith('/api/')) {
    handleApi(req, res, u, pathname).catch(e => sendJson(res, 500, { ok: false, error: e.message }));
    return;
  }
  serveStatic(req, res, pathname);
});

server.on('error', e => {
  if (process.send) { try { process.send({ error: e.code || 'ERR' }); } catch (err) { /* abaikan */ } }
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} sudah dipakai aplikasi lain (mungkin Stage Timer sudah berjalan).`);
    console.error(`  Tutup aplikasi tersebut, atau jalankan dengan port lain:  PORT=3001 node server.js\n`);
  } else {
    console.error(e);
  }
  setTimeout(() => process.exit(1), process.send ? 200 : 0);
});

server.listen(PORT, '0.0.0.0', () => {
  const ip = lanIps()[0] || 'localhost';
  const line = '─'.repeat(62);
  console.log(`\n  ${line}`);
  console.log(`   ${state.display.brand || 'STAGE TIMER'} · Stage Timer v${VERSION}`);
  console.log(`  ${line}`);
  console.log(`   Controller FOH   http://localhost:${PORT}/controller`);
  console.log(`   Layar Panggung   http://${ip}:${PORT}/display#k=${secure.key}`);
  console.log(`   Remote HP        http://${ip}:${PORT}/hp#k=${secure.key}`);
  console.log(`   QLab (OSC/UDP)   ${ip}  port ${OSC_PORT}   contoh: /timer/start`);
  console.log(`   Zona waktu       ${SERVER_TZ || '(perangkat)'} ${Core.tzLabel(SERVER_TZ)}`);
  if (PIN) console.log(`   PIN aktif        perangkat lain perlu PIN untuk mengontrol`);
  console.log(`   Perangkat lain   buka link dari tombol "Hubungkan HP" di controller (memuat kunci akses)`);
  console.log(`  ${line}`);
  console.log(`   Biarkan jendela ini terbuka selama show. Tekan Ctrl+C untuk berhenti.\n`);
  startOsc();
  cleanOrphans();
  recheckLogin();
  setInterval(recheckLogin, 6 * 3600 * 1000).unref();
  if (process.send) process.send({ ready: true, port: PORT });
});

function shutdown() {
  saveNow();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('disconnect', shutdown); // aplikasi desktop ditutup
process.on('SIGTERM', shutdown);
