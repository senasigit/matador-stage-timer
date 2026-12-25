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
// Jam server = jam ruang online (Firebase) saat tersambung, supaya timer di web/HP & aplikasi sama persis.
let clockSkew = 0;
const now = () => Date.now() + clockSkew;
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
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); cloudDirty(); }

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
  const r = Engine.exec(state, action, p, from, { now: now(), extra: SERVER_ACTIONS });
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

function clientCounts(localOnly) {
  const c = { display: 0, controller: 0, remote: 0 };
  for (const x of clients) if (c[x.role] !== undefined) c[x.role]++;
  if (!localOnly) for (const k in c) c[k] += cloud.counts[k] || 0; // perangkat yang tersambung lewat internet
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
    // kind 'out' = layar panggung yang meneruskan video kamera ke preview (HP / controller lain)
    shares: [...shares.values()].map(x => ({ id: x.sid, name: x.name, kind: x.kind || '' }))
      .concat(Object.entries(cloud.shares).filter(([id]) => !shares.has(id)).map(([id, x]) => ({ id, name: x.name, kind: x.kind, online: true }))),
    devices: [...new Set([...devices.values()].flat().concat(cloud.devices))],
    cloudSync: cloudPublic(),
    access: { key: secure.key },
    account: { app: APP, email: secure.login ? secure.login.email : '', loggedIn: loggedIn() },
    bridge: {
      enabled: b.enabled, roomId: b.roomId, apiKeySet: !!b.apiKey,
      status: bridgeStatus.state, statusText: bridgeStatus.text, statusAt: bridgeStatus.at,
    },
    serverTz: SERVER_TZ,
    serverNow: now(),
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
  cloudMetaDirty();
  req.on('close', () => {
    clients.delete(c);
    if (sid && ![...clients].some(x => x.sid === sid)) { shares.delete(sid); devices.delete(sid); }
    broadcast();
    cloudMetaDirty();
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
  const t = now();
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

  if (sub === 'time') return sendJson(res, 200, { now: now() });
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
      let n = sendSig(to, body.msg);
      if (!n && cloudSig(to, body.msg)) n = 1; // penerima tersambung lewat internet
      return sendJson(res, 200, { ok: true, delivered: n });
    }
    if (!/^[a-z0-9]{6,32}$/.test(sid)) return sendJson(res, 400, { ok: false, error: 'sid tidak valid' });
    if (sub === 'share') {
      if (body.on) shares.set(sid, { sid, name: str(body.name || 'Laptop', 60), kind: body.kind === 'out' ? 'out' : '' });
      else shares.delete(sid);
    } else {
      devices.set(sid, (Array.isArray(body.cams) ? body.cams : []).slice(0, 20).map(c => str(c, 120)).filter(Boolean));
    }
    broadcast();
    cloudMetaDirty();
    return sendJson(res, 200, { ok: true });
  }

  if (sub.startsWith('sync/')) return handleSyncApi(req, res, sub);

  if (sub === 'online/pull' || sub === 'online/push') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Gunakan POST' });
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* abaikan */ }
    if (onlineBusy) return sendJson(res, 409, { ok: false, error: 'Masih memproses sinkron sebelumnya…' });
    if (cs.room && !cs.off) return sendJson(res, 409, { ok: false, error: 'Sinkron otomatis sedang aktif — atur di Pengaturan → Offline & online' });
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
function tokenUid() {
  try { const p = JSON.parse(Buffer.from(tokCache.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); return String(p.user_id || p.sub || ''); } catch (e) { return ''; }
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
    if (e.denied) { console.warn('[login]', e.message); cloudStop(false); secure.login = null; tokCache = null; saveSecure(); broadcast(); }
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
      cloudBoot();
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
    await cloudStop(true);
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
  if (!r.ok) {
    const e = new Error(r.status === 401 ? 'Ditolak database online — akun belum diizinkan atau kunci ruang salah' : (j && j.error) || 'HTTP ' + r.status);
    e.status = r.status;
    throw e;
  }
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

// ───────────────────────────── Sinkron otomatis dengan ruang online ─────────────────────────────
// Aplikasi FOH tetap jalan penuh tanpa internet (server lokal ini sumber utamanya). Begitu ada internet,
// isi show disalin dua arah dengan satu ruang online, sehingga web & HP bisa ikut dari jaringan mana saja.
// Bila bagian yang sama diubah di dua tempat saat sinyal putus, isi aplikasi FOH yang dipakai.

const CS_FILE = path.join(DATA_DIR, 'cloudsync.json');
const SYNC_KEYS = ['rundown', 'currentId', 'timer', 'message', 'presets', 'display', 'docs', 'media', 'logos', 'video'];

function loadCs() {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(CS_FILE, 'utf8')) || {}; } catch (e) { j = {}; }
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  return {
    origin: /^https?:\/\/[^/]+$/.test(j.origin || '') ? j.origin : '',
    room: /^[a-z0-9]{8,32}$/.test(j.room || '') ? j.room : '',
    key: /^[a-z0-9]{16,64}$/.test(j.key || '') ? j.key : '',
    sid: /^[a-z0-9]{12}$/.test(j.sid || '') ? j.sid : randomKey(12),  // nama aplikasi ini di ruang online
    files: obj(j.files),        // file di data/media → { id, n, size } di ruang online
    skip: obj(j.skip),          // file yang tidak bisa diunggah (terlalu besar)
    lastH: obj(j.lastH),        // sidik isi terakhir yang sama di dua sisi, per bagian
    initial: j.initial === 'local' || j.initial === 'online' ? j.initial : '',
    off: !!j.off,               // pengguna memutus sinkron
    pids: Array.isArray(j.pids) ? j.pids.filter(x => typeof x === 'string') : [],
    skew: Number.isFinite(j.skew) ? j.skew : 0,
    // Ruang lama (sebelum ada "ruang aktif akun") dianggap otomatis: ikut ruang yang dipakai di web.
    auto: j.auto === undefined ? !!j.room : !!j.auto,
    linkedAt: Number.isFinite(j.linkedAt) ? j.linkedAt : 0,
  };
}
const cs = loadCs();
clockSkew = cs.skew;
function saveCs() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CS_FILE, JSON.stringify(cs, null, 2), { mode: 0o600 });
  } catch (e) { console.warn('[online] gagal menyimpan cloudsync.json:', e.message); }
}

const cloud = {
  gen: 0, status: 'off', error: '', at: 0, db: '', live: false, streams: [],
  s: undefined,                                   // salinan isi ruang online (rooms/R/s)
  counts: {}, shares: {}, devices: [],            // perangkat lain di ruang online
  echo: {},                                       // bagian yang baru dikirim: tunggu pantulannya
  pubShares: new Set(), pubPids: new Set(), metaKey: '',
  dropFiles: new Set(), echoTimer: null, timerSig: '', creating: false,
  queue: Promise.resolve(), pushTimer: null, recTimer: null, metaTimer: null, retry: null, pending: false,
};

const syncWanted = () => !!(cs.room && cs.key && !cs.off && secure.login);
function setCloud(status, error) {
  if (cloud.status === status && cloud.error === (error || '')) return;
  const prev = cloud.status;
  cloud.status = status; cloud.error = error || ''; cloud.at = Date.now();
  if (status === 'online') console.log(`[online] tersinkron dengan ruang ${cs.room}`);
  else if (error && status !== prev && status !== 'connecting') console.warn(`[online] ${status}: ${error}`);
  broadcast();
}
function cloudLinks() {
  if (!cs.room) return null;
  const o = cs.origin || ONLINE, r = cs.room, k = cs.key;
  return { hp: `${o}/hp#r=${r}&k=${k}`, display: `${o}/display#r=${r}`, share: `${o}/share#r=${r}`, controller: `${o}/controller#r=${r}&k=${k}` };
}
function publicStatus() {
  if (cs.off) return 'off';
  if (!secure.login) return cs.room || APP ? 'login' : 'off';
  if (!cs.room && !APP) return 'off'; // server lokal biasa: sinkron diaktifkan manual
  return cloud.status === 'off' ? 'connecting' : cloud.status;
}
function cloudPublic() {
  return {
    linked: !!cs.room, room: cs.room, off: cs.off, status: publicStatus(), app: APP, follows: true,
    error: cloud.error, at: cloud.at, pending: cloud.pending, links: cs.off ? null : cloudLinks(),
  };
}

// ---------- Sidik isi (urutan kunci tidak berpengaruh) ----------
function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
const hashOf = v => crypto.createHash('sha1').update(stable(v)).digest('base64');
/** Bentuk data seperti disimpan Realtime Database: null, [] dan {} kosong hilang. */
function dbShape(v) {
  if (Array.isArray(v)) { const a = v.map(dbShape).filter(x => x !== undefined); return a.length ? a : undefined; }
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) { const x = dbShape(v[k]); if (x !== undefined) o[k] = x; }
    return Object.keys(o).length ? o : undefined;
  }
  return v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? undefined : v;
}
function view(raw) {
  const pick = {};
  for (const k of SYNC_KEYS) if (raw && raw[k] !== undefined) pick[k] = raw[k];
  const n = Engine.normalize(dbShape(pick) || {}, { cloud: true });
  const h = {};
  for (const k of SYNC_KEYS) h[k] = hashOf(n[k]);
  return { n, h };
}
const syncable = d => d.kind === 'text' || (d.status === 'ready' && d.file && cs.files[d.file]);
/** Isi lokal dalam bentuk ruang online (file diganti ID file online). */
function localAsCloud() {
  const o = {};
  for (const k of SYNC_KEYS) o[k] = state[k];
  o.docs = state.docs.filter(syncable).map(d => {
    if (d.kind === 'text') return d;
    const f = cs.files[d.file];
    return Object.assign({}, d, { src: f.id, file: f.id, chunks: f.n, size: f.size,
      mime: d.mime || (d.kind === 'pdf' ? 'application/pdf' : LOGO_MIME[path.extname(d.file).slice(1).toLowerCase()] || 'image/png') });
  });
  o.logos = {};
  for (const k of Engine.LOGO_SLOTS) {
    const a = state.logos[k], f = a && cs.files[a.file];
    o.logos[k] = f ? { id: a.id, file: f.id, src: f.id, mime: a.mime, size: f.size, chunks: f.n } : null;
  }
  return JSON.parse(JSON.stringify(o));
}
function usedFiles() {
  const used = new Set();
  for (const d of state.docs) { if (d.file) used.add(d.file); if (d.src) used.add(d.src); }
  for (const k of Engine.LOGO_SLOTS) if (state.logos[k]) used.add(state.logos[k].file);
  return used;
}

// ---------- Antrean: kirim & terima dijalankan satu per satu ----------
function enqueue(fn) {
  const gen = cloud.gen;
  cloud.queue = cloud.queue.then(() => (gen === cloud.gen ? fn() : null)).catch(e => {
    if (gen !== cloud.gen) return;
    console.warn('[online]', e.message);
    if (e.status === 401 || e.status === 403) { setCloud('error', 'Ditolak database online — akun belum diizinkan atau kunci ruang salah'); return; }
    // jaringan putus: koneksi stream akan tersambung lagi lalu menyelaraskan semuanya
    clearTimeout(cloud.retry);
    cloud.retry = setTimeout(() => { if (cloud.live) cloudDirty(); }, 5000);
  });
  return cloud.queue;
}
function cloudDirty() {
  if (!syncWanted()) return;
  cloud.pending = true;
  clearTimeout(cloud.pushTimer);
  cloud.pushTimer = setTimeout(() => enqueue(pushNow), 60);
}

const proofOf = () => ({ k: cs.key, t: { '.sv': 'timestamp' } });
async function uploadFile(file) {
  const R = cs.room, full = path.join(MEDIA_DIR, path.basename(file));
  let buf;
  try { buf = fs.readFileSync(full); } catch (e) { return; }
  if (buf.length > CLOUD_MAX) { cs.skip[file] = 1; saveCs(); console.warn(`[online] ${file} lebih dari ${CLOUD_MAX / 1048576} MB — tidak disinkron`); return; }
  const id = uid() + uid();
  const n = Math.max(1, Math.ceil(buf.length / CLOUD_CHUNK));
  for (let i = 0; i < n; i++) {
    await rtdb(cloud.db, 'PATCH', '', {
      [`rooms/${R}/f/${id}/${i}`]: buf.subarray(i * CLOUD_CHUNK, (i + 1) * CLOUD_CHUNK).toString('base64'),
      [`proof/${R}`]: proofOf(),
    });
  }
  cs.files[file] = { id, n, size: buf.length };
  saveCs();
}
async function downloadFile(asset, prefix, fallbackExt) {
  const parts = Engine.toArray(await rtdb(cloud.db, 'GET', `rooms/${cs.room}/f/${asset.file || asset.id}`)) || [];
  if (!parts.length) return '';
  const buf = Buffer.concat(parts.map(b => Buffer.from(String(b), 'base64')));
  const file = `${prefix}${uid()}.${EXT_BY_MIME[asset.mime] || fallbackExt}`;
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.writeFileSync(path.join(MEDIA_DIR, file), buf);
  cs.files[file] = { id: asset.file || asset.id, n: parts.length, size: buf.length };
  return file;
}
function localFileOf(cid) {
  for (const [f, x] of Object.entries(cs.files)) if (x.id === cid && fs.existsSync(path.join(MEDIA_DIR, f))) return f;
  return '';
}

async function pushNow() {
  if (!cloud.live || cs.initial === 'online' || cloud.s === undefined) return;
  // File baru (dokumen / logo) diunggah dulu
  for (const d of state.docs) if (d.kind !== 'text' && d.status === 'ready' && d.file && !cs.files[d.file] && !cs.skip[d.file]) await uploadFile(d.file);
  for (const k of Engine.LOGO_SLOTS) { const a = state.logos[k]; if (a && !cs.files[a.file] && !cs.skip[a.file]) await uploadFile(a.file); }

  const R = cs.room, loc = view(localAsCloud()), upd = {}, sent = [];
  for (const k of SYNC_KEYS) {
    if (loc.h[k] === cs.lastH[k]) continue;
    const v = dbShape(loc.n[k]);
    upd[`rooms/${R}/s/${k}`] = v === undefined ? null : v;
    sent.push(k);
  }
  const used = usedFiles(), gone = Object.keys(cs.files).filter(f => !used.has(f));
  for (const f of gone) upd[`rooms/${R}/f/${cs.files[f].id}`] = null; // dokumen yang dihapus di aplikasi
  const drop = [...cloud.dropFiles];
  for (const id of drop) upd[`rooms/${R}/f/${id}`] = null;
  if (!Object.keys(upd).length) { cloud.pending = false; broadcast(); return; }
  upd[`proof/${R}`] = proofOf();
  await rtdb(cloud.db, 'PATCH', '', upd);
  const until = Date.now() + 5000;
  for (const k of sent) { cs.lastH[k] = loc.h[k]; cloud.echo[k] = { h: loc.h[k], until }; }
  for (const f of gone) { delete cs.files[f]; delete cs.skip[f]; }
  for (const id of drop) cloud.dropFiles.delete(id);
  saveCs();
  cloud.pending = false;
  broadcast();
}

async function reconcile() {
  if (cloud.s === undefined) return;
  if (cloud.s === null) { cloud.live = false; setCloud('error', 'Ruang online tidak ditemukan (sudah dihapus?) — buat ruang baru di Pengaturan → Offline & online'); return; }
  const gen = cloud.gen;
  const rem = view(cloud.s), loc = view(localAsCloud());
  const apply = [];
  let push = false;
  for (const k of SYNC_KEYS) {
    const e = cloud.echo[k];
    if (e) {
      if (rem.h[k] === e.h || Date.now() > e.until) delete cloud.echo[k];
      else { // tunggu pantulan kiriman sendiri; bila tidak datang, periksa lagi setelah batas waktunya
        clearTimeout(cloud.echoTimer);
        cloud.echoTimer = setTimeout(() => enqueue(reconcile), e.until - Date.now() + 50);
        continue;
      }
    }
    if (rem.h[k] === loc.h[k]) { cs.lastH[k] = rem.h[k]; continue; }
    if (cs.initial === 'local') {
      push = true;
      if (k === 'docs' || k === 'logos') { // file lama ruang itu tidak dipakai lagi
        const mine = new Set(Object.values(cs.files).map(x => x.id));
        const list = k === 'docs' ? rem.n.docs : Engine.LOGO_SLOTS.map(x => rem.n.logos[x]).filter(Boolean);
        for (const a of list) if (a.file && !mine.has(a.file)) cloud.dropFiles.add(a.file);
      }
      continue;
    }
    if (cs.initial === 'online') { apply.push(k); continue; }
    if (rem.h[k] === cs.lastH[k] || loc.h[k] !== cs.lastH[k]) { push = true; continue; } // perubahan lokal menang
    apply.push(k);
  }
  if (apply.length) {
    const next = {};
    for (const k of apply) next[k] = rem.n[k];
    let files = false;
    if (next.docs) {
      files = true;
      const docs = [];
      for (const d of next.docs) {
        if (d.kind === 'text') { docs.push(d); continue; }
        const lf = localFileOf(d.file) || await downloadFile(d, '', d.kind === 'pdf' ? 'pdf' : 'png');
        if (!lf) continue; // file tidak ada lagi di ruang online
        const old = state.docs.find(x => x.id === d.id && x.file === lf);
        docs.push(Object.assign({}, d, { src: old ? old.src : lf, file: lf, chunks: 0, status: 'ready', error: '' }));
      }
      // dokumen lokal yang belum bisa disinkron (masih dikonversi / terlalu besar) tetap disimpan
      for (const d of state.docs) if (!syncable(d) && !docs.some(x => x.id === d.id)) docs.push(d);
      next.docs = docs;
    }
    if (next.logos) {
      files = true;
      const logos = { event: null, team: null };
      for (const s of Engine.LOGO_SLOTS) {
        const a = next.logos[s];
        if (!a) continue;
        const lf = localFileOf(a.file) || await downloadFile(a, 'logo-', 'png');
        if (lf) logos[s] = { id: a.id, file: lf, src: lf, mime: a.mime, size: a.size, chunks: 0 };
      }
      next.logos = logos;
    }
    if (gen !== cloud.gen) return; // sinkron dihentikan / pindah ruang saat mengunduh
    // Selama mengunduh file, FOH mungkin sudah mengubah bagian yang sama: perubahan FOH menang.
    const now2 = view(localAsCloud());
    for (const k of Object.keys(next)) if (now2.h[k] !== loc.h[k]) { delete next[k]; push = true; }
    const applied = Object.keys(next);
    const oldUsed = usedFiles();
    Object.assign(state, next);
    if (!state.rundown.some(t => t.id === state.currentId)) state.currentId = state.rundown[0] ? state.rundown[0].id : null;
    if (state.media.docId && !state.docs.some(d => d.id === state.media.docId)) state.media.docId = null;
    const after = view(localAsCloud());
    for (const k of applied) cs.lastH[k] = after.h[k] === rem.h[k] ? rem.h[k] : cs.lastH[k];
    if (next.timer) cloud.timerSig = stable(state.timer);
    if (applied.length) commit();
    if (files) {
      // Hanya file milik dokumen / logo yang dihapus di web (bukan file yang sedang di-upload / dikonversi).
      const used = usedFiles();
      for (const f of oldUsed) if (!used.has(f)) fs.unlink(path.join(MEDIA_DIR, path.basename(f)), () => {});
      for (const f of Object.keys(cs.files)) if (!used.has(f)) { if (!oldUsed.has(f)) fs.unlink(path.join(MEDIA_DIR, path.basename(f)), () => {}); delete cs.files[f]; }
    }
    if (applied.length) console.log(`[online] diperbarui dari ruang online: ${applied.join(', ')}`);
  }
  const wasInitial = cs.initial;
  cs.initial = '';
  saveCs();
  if (push || wasInitial === 'local') cloudDirty();
  else if (!apply.length && cloud.pending) cloudDirty();
}

// ---------- Perangkat lain: tanda tersambung, share layar, kamera, sinyal WebRTC ----------
function cloudMetaDirty() {
  if (!cloud.live) return;
  clearTimeout(cloud.metaTimer);
  cloud.metaTimer = setTimeout(() => enqueue(pushMeta), 300);
}
async function pushMeta(force) {
  if (!cloud.live) return;
  const R = cs.room, c = clientCounts(true), want = {};
  for (const role of ['display', 'controller', 'remote']) for (let i = 0; i < Math.min(c[role], 20); i++) want[`${cs.sid}-${role[0]}${i}`] = role;
  const sh = {};
  for (const [sid, x] of shares) sh[sid] = x.kind ? { name: x.name, kind: x.kind } : { name: x.name };
  const cams = [...new Set([...devices.values()].flat())].slice(0, 20);
  const key = stable([want, sh, cams]);
  if (!force && key === cloud.metaKey) return;
  const camsChanged = force || stable(cams) !== cloud.camsKey;
  const upd = {};
  for (const pid of new Set([...cloud.pubPids, ...cs.pids])) if (!want[pid]) upd[`rooms/${R}/p/${pid}`] = null;
  for (const pid in want) if (!cloud.pubPids.has(pid)) upd[`rooms/${R}/p/${pid}`] = want[pid];
  for (const sid of cloud.pubShares) if (!sh[sid]) upd[`rooms/${R}/shares/${sid}`] = null;
  for (const sid in sh) upd[`rooms/${R}/shares/${sid}`] = Object.assign({}, sh[sid], { at: { '.sv': 'timestamp' } });
  if (Object.keys(upd).length) await rtdb(cloud.db, 'PATCH', '', upd);
  cloud.pubPids = new Set(Object.keys(want));
  cloud.pubShares = new Set(Object.keys(sh));
  cs.pids = [...cloud.pubPids];
  cloud.metaKey = key;
  saveCs();
  if (camsChanged) { cloud.camsKey = stable(cams); await measureClock(cams); }
}
// Selisih jam komputer ini dengan jam server Firebase (diukur saat menulis daftar kamera).
async function measureClock(cams) {
  let best = null;
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    const j = await rtdb(cloud.db, 'PUT', `rooms/${cs.room}/dev/${cs.sid}`, { cams: cams || [], at: { '.sv': 'timestamp' } });
    const t1 = Date.now();
    if (j && Number.isFinite(j.at) && (!best || t1 - t0 < best.rtt)) best = { rtt: t1 - t0, off: j.at - (t0 + t1) / 2 };
    if (best && best.rtt < 150) break;
  }
  if (best && best.rtt < 3000) {
    const skew = Math.round(best.off);
    if (Math.abs(skew - clockSkew) > 30) {
      // Timer yang sedang jalan tetap menunjukkan sisa waktu yang sama setelah jam diselaraskan.
      const d = skew - clockSkew;
      clockSkew = skew; cs.skew = skew; saveCs();
      // (timer yang dimulai dari web sudah memakai jam server, jadi tidak digeser)
      if (state.timer.running && state.timer.startedAt && stable(state.timer) !== cloud.timerSig) { state.timer.startedAt += d; commit(); } else broadcast();
    }
  }
}
function cloudSig(to, msg) {
  if (!cloud.live || !/^[a-z0-9]{6,32}$/.test(to)) return false;
  const m = Object.assign({}, msg, { t: { '.sv': 'timestamp' } });
  rtdb(cloud.db, 'POST', `rooms/${cs.room}/sig/${to}`, m).catch(e => console.warn('[online] sinyal gagal:', e.message));
  return true;
}

// ---------- Stream dari Firebase (REST, text/event-stream) ----------
function setAt(root, parts, v) {
  if (!parts.length) return v;
  root = root && typeof root === 'object' ? root : {};
  let o = root;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!o[parts[i]] || typeof o[parts[i]] !== 'object') o[parts[i]] = {};
    o = o[parts[i]];
  }
  const last = parts[parts.length - 1];
  if (v === null) delete o[last]; else o[last] = v;
  return root;
}
function applyEvent(root, ev, p, data) {
  const parts = String(p || '/').split('/').filter(Boolean);
  if (ev === 'put') return setAt(root, parts, data);
  let out = root;
  for (const k of Object.keys(data || {})) out = setAt(out, parts.concat(k.split('/').filter(Boolean)), data[k]);
  return out;
}
function openStream(p, onData) {
  const ac = new AbortController();
  let last = Date.now();
  const wd = setInterval(() => { if (Date.now() - last > 75000) ac.abort(); }, 5000);
  const done = (async () => {
    const qs = new URLSearchParams({ auth: await idToken() });
    if (EMU) qs.set('ns', 'matador-stage-timer-default-rtdb');
    const r = await fetch(`${cloud.db}/${p}.json?${qs}`, { headers: { Accept: 'text/event-stream' }, signal: ac.signal });
    if (!r.ok) { const e = new Error(r.status === 401 ? 'Ditolak database online — akun belum diizinkan' : 'HTTP ' + r.status); e.status = r.status; throw e; }
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of r.body) {
      last = Date.now();
      buf += dec.decode(chunk, { stream: true }).replace(/\r/g, '');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let ev = '', data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (ev === 'put' || ev === 'patch') { const j = JSON.parse(data); onData(ev, j.path, j.data); }
        else if (ev === 'cancel') { const e = new Error('Akses ke ruang online ditolak'); e.status = 401; throw e; }
        else if (ev === 'auth_revoked') { tokCache = null; const e = new Error('Sesi login diperbarui'); e.revoked = true; throw e; }
      }
    }
    const e = new Error('Koneksi online ditutup server');
    e.revoked = true; // ditutup rapi oleh server: sambung ulang langsung
    throw e;
  })().finally(() => clearInterval(wd));
  return { close: () => ac.abort(), done };
}

async function cloudRun(gen) {
  let delay = 2000;
  while (gen === cloud.gen && syncWanted()) {
    const t0 = Date.now();
    const mirrors = { p: {}, shares: {}, dev: {}, sig: {} };
    const streams = [];
    const mine = () => gen === cloud.gen; // putaran lama (setelah sambung ulang / pindah ruang) tidak boleh mengubah apa pun
    let quick = false;
    try {
      if (cloud.status !== 'offline' && cloud.status !== 'online') setCloud('connecting'); // tidak berkedip saat sambung ulang
      const db = await onlineDb(cs.origin || ONLINE);
      if (!(await idToken())) { setCloud('login', 'Masuk dengan akun Google kru dulu'); return; }
      if (!mine()) return;
      cloud.db = db;
      cloud.s = undefined;
      const R = cs.room;
      let gotS;
      const ready = new Promise(resolve => { gotS = resolve; });
      streams.push(openStream(`rooms/${R}/s`, (ev, p, data) => {
        if (!mine()) return;
        cloud.s = applyEvent(cloud.s === undefined ? null : cloud.s, ev, p, data);
        if (cloud.s && typeof cloud.s === 'object' && !Object.keys(cloud.s).length) cloud.s = null;
        gotS();
        clearTimeout(cloud.recTimer);
        cloud.recTimer = setTimeout(() => enqueue(reconcile), 40);
      }));
      const side = (name, after) => streams.push(openStream(`rooms/${R}/${name}`, (ev, p, data) => {
        if (!mine()) return;
        mirrors[name] = applyEvent(mirrors[name], ev, p, data) || {};
        after(mirrors[name]);
      }));
      side('p', v => {
        const c = { display: 0, controller: 0, remote: 0 };
        for (const k in v) if (!k.startsWith(cs.sid) && c[v[k]] !== undefined) c[v[k]]++;
        cloud.counts = c; broadcast();
      });
      side('shares', v => {
        const o = {};
        for (const k in v) if (/^[a-z0-9]{6,32}$/.test(k) && !shares.has(k)) o[k] = { name: str((v[k] && v[k].name) || 'Laptop', 60), kind: v[k] && v[k].kind === 'out' ? 'out' : '' };
        cloud.shares = o; broadcast();
      });
      side('dev', v => {
        const out = new Set();
        for (const k in v) if (k !== cs.sid) (Engine.toArray(v[k] && v[k].cams) || []).forEach(c => c && out.add(str(c, 120)));
        cloud.devices = [...out]; broadcast();
      });
      side('sig', v => {
        for (const to of Object.keys(v)) {
          if (![...clients].some(c => c.sid === to)) continue;
          for (const id of Object.keys(v[to] || {})) {
            const m = v[to][id];
            delete v[to][id];
            if (m && typeof m === 'object') { delete m.t; sendSig(to, m); }
            rtdb(db, 'DELETE', `rooms/${R}/sig/${to}/${id}`).catch(() => {});
          }
        }
      });
      const uid = tokenUid();
      if (uid) streams.push(openStream(`me/${uid}`, (ev, p, data) => {
        if (!mine()) return;
        mirrors.me = applyEvent(mirrors.me || null, ev, p, data);
        followMyRoom(mirrors.me, db);
      }));
      cloud.streams = streams;
      const failed = Promise.race(streams.map(s => s.done));
      let timer;
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Tidak ada jawaban dari ruang online')), 30000); });
      try { await Promise.race([ready, failed, timeout]); } finally { clearTimeout(timer); }
      if (!mine()) return;
      cloud.live = cloud.s !== null;
      if (cloud.live) {
        setCloud('online');
        enqueue(() => pushMeta(true));
      }
      const tick = setInterval(() => { if (mine() && cloud.live) enqueue(() => pushMeta(true)); }, 10 * 60000);
      await failed.finally(() => clearInterval(tick));
    } catch (e) {
      if (!mine()) return;
      if (e.revoked) quick = true; // token login habis (tiap ± 1 jam): sambung ulang langsung, tanpa tampil offline
      else {
        const denied = e.status === 401 || e.status === 403 || e.denied;
        if (cloud.status !== 'error' || denied) setCloud(denied ? 'error' : 'offline', denied ? e.message : 'Tidak ada internet — aplikasi tetap jalan, sinkron otomatis saat internet kembali');
      }
    } finally {
      for (const s of streams) s.close();
      if (mine()) {
        cloud.streams = [];
        cloud.live = false;
        cloud.counts = {}; cloud.shares = {}; cloud.devices = [];
        cloud.pubPids = new Set(); cloud.pubShares = new Set(); cloud.metaKey = '';
        broadcast();
      }
    }
    if (quick) { delay = 2000; await new Promise(r => setTimeout(r, 500)); continue; }
    if (Date.now() - t0 > 60000) delay = 2000;
    await new Promise(r => setTimeout(r, delay));
    delay = Math.min(30000, delay * 2);
  }
}

// ---------- Ruang aktif akun (me/<uid>): aplikasi ikut ruang yang dibuka / dibuat di web ----------
let following = '';
function followMyRoom(v, db) {
  if (!v || typeof v !== 'object' || !/^[a-z0-9]{8,32}$/.test(v.room || '') || !/^[a-z0-9]{16,64}$/.test(v.key || '')) return;
  if (v.room === cs.room || following === v.room) return;
  if (!(cs.auto || (+v.at || 0) > (cs.linkedAt || 0))) return; // ruang yang dipilih di aplikasi sesudahnya tetap dipakai
  following = v.room;
  rtdb(db, 'GET', `rooms/${v.room}/s`, undefined, 'shallow=true').then(ok => {
    if (!ok) return; // ruang itu sudah dihapus
    console.log(`[online] mengikuti ruang yang dipakai di web: ${v.room}`);
    return cloudUse({ origin: cs.origin || ONLINE, room: v.room, key: v.key }, 'online', { linkedAt: +v.at || now() });
  }).catch(e => console.warn('[online] tidak bisa pindah ke ruang web:', e.message)).finally(() => { following = ''; });
}
async function claimMyRoom(db) {
  const uid = tokenUid();
  if (!uid || !cs.room) return;
  await rtdb(db, 'PUT', `me/${uid}`, { room: cs.room, key: cs.key, at: { '.sv': 'timestamp' } })
    .catch(e => console.warn('[online] gagal menandai ruang aktif:', e.message));
}

/** Mulai / ulangi sinkron (dipanggil saat start, setelah login, setelah menyambung ruang). */
function cloudBoot() {
  if (!secure.login || cs.off) return;
  if (!cs.room) {
    if (APP && !cloud.creating) {
      cloud.creating = true;
      cloudCreate().catch(e => {
        console.warn('[online] belum bisa membuat ruang online:', e.message);
        setCloud('offline', 'Belum ada internet — ruang online dibuat otomatis begitu internet tersedia');
        setTimeout(cloudBoot, 30000).unref();
      }).finally(() => { cloud.creating = false; });
    }
    return;
  }
  for (const st of cloud.streams) st.close(); // putaran lama berhenti sendiri
  cloud.streams = [];
  cloud.live = false;
  cloud.gen++;
  cloud.echo = {};
  cloudRun(cloud.gen);
}
async function cloudStop(clearRemote) {
  const wasLive = cloud.live, R = cs.room;
  cloud.gen++;
  for (const s of cloud.streams) s.close();
  cloud.streams = [];
  cloud.live = false;
  clearTimeout(cloud.pushTimer); clearTimeout(cloud.metaTimer); clearTimeout(cloud.recTimer);
  if (wasLive && R) {
    // hapus tanda tersambung & share dari aplikasi ini
    const upd = {};
    for (const pid of new Set([...cloud.pubPids, ...cs.pids])) upd[`rooms/${R}/p/${pid}`] = null;
    for (const sid of cloud.pubShares) upd[`rooms/${R}/shares/${sid}`] = null;
    upd[`rooms/${R}/dev/${cs.sid}`] = null;
    await rtdb(cloud.db, 'PATCH', '', upd).then(() => { cs.pids = []; saveCs(); }, () => {});
  }
  cloud.counts = {}; cloud.shares = {}; cloud.devices = [];
  cloud.pubPids = new Set(); cloud.pubShares = new Set();
  setCloud('off');
  if (clearRemote) broadcast();
}

/** Buat ruang online baru berisi show di aplikasi ini. */
async function cloudCreate(manual) {
  if (!secure.login) throw new Error('Masuk dengan akun Google kru dulu');
  const db = await onlineDb(ONLINE);
  if (!(await idToken())) throw new Error('Masuk dengan akun Google kru dulu');
  // Akun ini sudah punya ruang aktif (dibuka di web / aplikasi lain) → gabung ke sana, jangan bikin ruang sendiri.
  const uid = tokenUid();
  const mine = uid ? await rtdb(db, 'GET', `me/${uid}`).catch(() => null) : null;
  const okPtr = mine && typeof mine === 'object' && /^[a-z0-9]{8,32}$/.test(mine.room || '') && /^[a-z0-9]{16,64}$/.test(mine.key || '');
  if (!manual && okPtr && (await rtdb(db, 'GET', `rooms/${mine.room}/s`, undefined, 'shallow=true').catch(() => null))) {
    try { // cadangan isi lokal sebelum diganti isi ruang online
      fs.writeFileSync(path.join(DATA_DIR, `cadangan-sebelum-gabung-${Date.now()}.json`), JSON.stringify(state));
    } catch (e) { /* abaikan */ }
    console.log(`[online] bergabung ke ruang aktif akun: ${mine.room}`);
    await cloudUse({ origin: ONLINE, room: mine.room, key: mine.key }, 'online', { linkedAt: +mine.at || now() });
    return mine.room;
  }
  const room = randomKey(12), key = randomKey(24);
  await rtdb(db, 'PATCH', '', {
    [`keys/${room}`]: key,
    [`proof/${room}`]: { k: key, t: { '.sv': 'timestamp' } },
    [`rooms/${room}/s/display`]: dbShape(state.display),
  });
  // Dibuat manual, atau ruang aktif akun belum ada / sudah dihapus → ruang ini jadi ruang aktif, web ikut membukanya.
  await cloudUse({ origin: ONLINE, room, key }, 'local');
  await claimMyRoom(db);
  console.log(`[online] ruang online baru dibuat: ${room}`);
  return room;
}
async function cloudUse(L, prefer, opt) {
  await cloudStop(false);
  const same = L.room === cs.room;
  Object.assign(cs, { origin: L.origin, room: L.room, key: L.key, files: same ? cs.files : {}, skip: same ? cs.skip : {}, lastH: {}, initial: prefer, off: false, pids: [],
    auto: false, linkedAt: (opt && opt.linkedAt) || now() });
  cloud.dropFiles = new Set();
  saveCs();
  broadcast();
  cloudBoot();
}

async function handleSyncApi(req, res, sub) {
  if (!isLocalReq(req)) return sendJson(res, 403, { ok: false, error: 'Hanya dari komputer FOH' });
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Gunakan POST' });
  let body = {};
  try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) { /* abaikan */ }
  try {
    if (!secure.login) throw new Error('Masuk dengan akun Google kru dulu (Pengaturan → Akun & akses)');
    if (sub === 'sync/create') {
      if (cs.room && !cs.off && !body.force) throw new Error('Sudah tersambung ke ruang ' + cs.room);
      const room = await cloudCreate(!body.join); // join: tombol Aktifkan → gabung ke ruang aktif akun bila ada
      return sendJson(res, 200, { ok: true, room });
    }
    if (sub === 'sync/link') {
      const L = parseRoomLink(body.link);
      if (!L.key) throw new Error('Pakai link CONTROLLER (yang memuat kunci k=…), bukan link layar');
      const db = await onlineDb(L.origin);
      if (!(await rtdb(db, 'GET', `rooms/${L.room}/s`, undefined, 'shallow=true'))) throw new Error('Ruang online tidak ditemukan');
      await cloudUse(L, body.prefer === 'local' ? 'local' : 'online');
      await claimMyRoom(db);
      return sendJson(res, 200, { ok: true, room: L.room });
    }
    if (sub === 'sync/off') {
      await cloudStop(false);
      cs.off = true; saveCs(); broadcast();
      return sendJson(res, 200, { ok: true });
    }
    if (sub === 'sync/on') {
      cs.off = false; saveCs(); cloudBoot(); broadcast();
      return sendJson(res, 200, { ok: true });
    }
  } catch (e) {
    return sendJson(res, 400, { ok: false, error: e.message });
  }
  return sendJson(res, 404, { ok: false, error: 'Tidak dikenal' });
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
  cloudBoot();
  if (process.send) process.send({ ready: true, port: PORT });
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  saveNow();
  // Hapus tanda "tersambung" aplikasi ini dari ruang online (maks. 1,5 detik), lalu keluar.
  Promise.race([cloudStop(false), new Promise(r => setTimeout(r, 1500))]).then(() => process.exit(0), () => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('disconnect', shutdown); // aplikasi desktop ditutup
