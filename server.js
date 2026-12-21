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
const DATA_DIR = path.join(__dirname, 'data');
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

function exec(action, params, from) {
  const p = params && typeof params === 'object' ? params : {};
  const r = Engine.exec(state, action, p, from, { now: Date.now(), extra: SERVER_ACTIONS });
  if (!r.ok) return { ok: false, error: r.error };
  broadcast();
  scheduleSave();
  for (const d of r.removedDocs) {
    for (const f of new Set([d.src, d.file].filter(Boolean))) fs.unlink(path.join(MEDIA_DIR, path.basename(f)), () => {});
  }
  if (isExternal(r.name)) {
    const extra = r.name === 'message' ? ' "' + state.message.text + '"' : '';
    console.log(`[${new Date().toLocaleTimeString('id-ID')}] ${from.padEnd(4)} → ${r.name}${extra}`);
    bridgeForward(r.name, p, r.adjustMs);
  }
  return r.data ? { ok: true, data: r.data } : { ok: true };
}

// ───────────────────────────── Real-time (SSE) ─────────────────────────────

const clients = new Set();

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
    docs: state.docs.map(d => ({
      id: d.id, name: d.name, kind: d.kind, file: d.file, pages: d.pages,
      size: d.size, status: d.status, error: d.error,
    })),
    media: state.media,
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
  });
  res.write('retry: 1500\n\n');
  const c = { res, role };
  clients.add(c);
  broadcast();
  req.on('close', () => { clients.delete(c); broadcast(); });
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
};
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Pin',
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

function handleUpload(req, res, q) {
  const name = path.basename(str(q.name || 'dokumen', 120).trim()) || 'dokumen';
  const ext = path.extname(name).slice(1).toLowerCase();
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
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} sudah dipakai aplikasi lain (mungkin Stage Timer sudah berjalan).`);
    console.error(`  Tutup aplikasi tersebut, atau jalankan dengan port lain:  PORT=3001 node server.js\n`);
  } else {
    console.error(e);
  }
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  const ip = lanIps()[0] || 'localhost';
  const line = '─'.repeat(62);
  console.log(`\n  ${line}`);
  console.log(`   ${state.display.brand || 'STAGE TIMER'} · Stage Timer v${VERSION}`);
  console.log(`  ${line}`);
  console.log(`   Controller FOH   http://localhost:${PORT}/controller`);
  console.log(`   Layar Panggung   http://${ip}:${PORT}/display`);
  console.log(`   Remote HP        http://${ip}:${PORT}/hp`);
  console.log(`   QLab (OSC/UDP)   ${ip}  port ${OSC_PORT}   contoh: /timer/start`);
  console.log(`   Zona waktu       ${SERVER_TZ || '(perangkat)'} ${Core.tzLabel(SERVER_TZ)}`);
  if (PIN) console.log(`   PIN aktif        perangkat lain perlu PIN untuk mengontrol`);
  console.log(`  ${line}`);
  console.log(`   Biarkan jendela ini terbuka selama show. Tekan Ctrl+C untuk berhenti.\n`);
  startOsc();
});

function shutdown() {
  saveNow();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
