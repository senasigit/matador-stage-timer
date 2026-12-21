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
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max);
const first = (...vals) => vals.find(v => v !== undefined && v !== null && v !== '');
const truthy = v => v === true || v === 1 || /^(1|true|on|yes|ya)$/i.test(String(v == null ? '' : v));
const hasTarget = p => p && (p.id || (p.index !== undefined && p.index !== null && p.index !== ''));

function onOff(v, current) {
  if (v === undefined || v === null || v === '' || /^toggle$/i.test(String(v))) return !current;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (/^(1|true|on|yes|ya)$/i.test(String(v))) return true;
  if (/^(0|false|off|no|tidak)$/i.test(String(v))) return false;
  return !current;
}

function isValidTz(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}

// ───────────────────────────── State ─────────────────────────────

const MODES = ['down', 'up', 'tod'];
const COLORS = ['white', 'yellow', 'green', 'red'];
const DEFAULT_PRESETS = [
  'WRAP UP', '5 MENIT LAGI', '1 MENIT LAGI', 'WAKTU HABIS', 'LIHAT KAMERA',
  'SUARA LEBIH KERAS', 'PELAN-PELAN', 'COMMERCIAL BREAK', 'STANDBY'
];
const DEFAULT_DISPLAY = {
  theme: 'night', brightness: 100, blackout: false, onAir: false, view: 'timer',
  showClock: true, showTitle: true, showSpeaker: true, showProgress: true, showNext: false,
  timezone: '', hour12: false, brand: 'MATADOR TV', remoteControl: true,
  flashAt: 0, flashCount: 0
};

function cleanTimer(src, base) {
  const t = Object.assign(
    { id: uid(), title: 'Segmen baru', speaker: '', mode: 'down', duration: 300, target: '', yellow: 60, red: 15 },
    base || {}
  );
  src = src || {};
  if (src.title !== undefined) t.title = str(src.title, 80).trim() || 'Tanpa judul';
  if (src.speaker !== undefined) t.speaker = str(src.speaker, 80).trim();
  if (MODES.includes(src.mode)) t.mode = src.mode;
  if (src.duration !== undefined) {
    const d = Core.parseDuration(src.duration, 's');
    if (d != null) t.duration = clamp(d, 0, 99 * 3600);
  }
  if (src.target !== undefined) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(src.target || ''));
    t.target = m && +m[1] < 24 && +m[2] < 60 ? ('0' + m[1]).slice(-2) + ':' + m[2] : '';
  }
  for (const k of ['yellow', 'red']) {
    if (src[k] !== undefined) {
      const d = Core.parseDuration(src[k], 's');
      if (d != null) t[k] = clamp(d, 0, 86400);
    }
  }
  return t;
}

function cleanPresets(list) {
  if (!Array.isArray(list)) return DEFAULT_PRESETS.slice();
  return list.map(x => str(x, 120).trim()).filter(Boolean).slice(0, 40);
}

const DISPLAY_RULES = {
  theme: v => (['night', 'day', 'auto'].includes(v) ? v : undefined),
  brightness: v => { const n = Number(v); return Number.isFinite(n) ? clamp(Math.round(n), 5, 100) : undefined; },
  view: v => (['timer', 'clock'].includes(v) ? v : undefined),
  timezone: v => (v === '' || (typeof v === 'string' && isValidTz(v)) ? v : undefined),
  brand: v => str(v, 40).trim(),
};
for (const k of ['blackout', 'onAir', 'showClock', 'showTitle', 'showSpeaker', 'showProgress', 'showNext', 'hour12', 'remoteControl']) {
  DISPLAY_RULES[k] = v => (typeof v === 'boolean' ? v : undefined);
}
function applyDisplay(target, src) {
  if (!src || typeof src !== 'object') return;
  for (const k of Object.keys(DISPLAY_RULES)) {
    if (src[k] === undefined) continue;
    const v = DISPLAY_RULES[k](src[k]);
    if (v !== undefined) target[k] = v;
  }
}

function defaultState() {
  const rundown = [
    cleanTimer({ title: 'Opening', duration: 180 }),
    cleanTimer({ title: 'Segmen 1', duration: 600 }),
    cleanTimer({ title: 'Commercial Break', duration: 180, yellow: 30, red: 10 }),
    cleanTimer({ title: 'Segmen 2', duration: 600 }),
    cleanTimer({ title: 'Closing', duration: 120 }),
  ];
  return {
    rev: 0,
    rundown,
    currentId: rundown[0].id,
    timer: { running: false, startedAt: 0, elapsed: 0, adjust: 0 },
    message: { text: '', color: 'white', visible: false, blink: false, from: '', at: 0 },
    presets: DEFAULT_PRESETS.slice(),
    display: Object.assign({}, DEFAULT_DISPLAY),
    docs: [],
    media: { docId: null, page: 1, visible: false, pip: true },
    bridge: { enabled: false, roomId: '', apiKey: '', messageId: '' },
  };
}

function loadState() {
  const s = defaultState();
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[data] state.json tidak terbaca, memakai data awal:', e.message);
    return s;
  }
  if (Array.isArray(raw.rundown)) {
    s.rundown = raw.rundown.slice(0, 300).map(t =>
      cleanTimer(t, { id: typeof t.id === 'string' && t.id ? t.id.slice(0, 32) : uid() }));
  }
  s.currentId = s.rundown.some(t => t.id === raw.currentId) ? raw.currentId : (s.rundown[0] ? s.rundown[0].id : null);
  if (raw.timer) {
    const num = v => (Number.isFinite(+v) ? +v : 0);
    s.timer = {
      running: !!raw.timer.running, startedAt: num(raw.timer.startedAt),
      elapsed: Math.max(0, num(raw.timer.elapsed)), adjust: num(raw.timer.adjust),
    };
    if (s.timer.running && !s.timer.startedAt) s.timer.running = false;
  }
  if (raw.message) {
    s.message.text = str(raw.message.text, 300);
    s.message.color = COLORS.includes(raw.message.color) ? raw.message.color : 'white';
    s.message.visible = !!raw.message.visible && !!s.message.text;
    s.message.blink = !!raw.message.blink;
    s.message.from = str(raw.message.from, 16);
  }
  if (raw.presets) s.presets = cleanPresets(raw.presets);
  if (raw.display) applyDisplay(s.display, raw.display);
  if (Array.isArray(raw.docs)) {
    s.docs = raw.docs.filter(d => d && typeof d.id === 'string' && typeof d.src === 'string'
      && fs.existsSync(path.join(MEDIA_DIR, path.basename(d.src)))).map(d => {
      const doc = {
        id: d.id.slice(0, 32), name: str(d.name, 120), kind: d.kind === 'image' ? 'image' : 'pdf',
        src: path.basename(d.src), file: d.file ? path.basename(String(d.file)) : '',
        pages: Math.max(0, parseInt(d.pages, 10) || 0), size: +d.size || 0, at: +d.at || 0,
        status: d.status === 'ready' ? 'ready' : 'error', error: str(d.error, 200),
      };
      if (doc.status === 'ready' && (!doc.file || !fs.existsSync(path.join(MEDIA_DIR, doc.file)))) {
        doc.status = 'error'; doc.error = 'File hilang';
      }
      if (d.status === 'converting') doc.error = 'Konversi terputus — upload ulang';
      return doc;
    });
  }
  if (raw.media) {
    s.media.docId = s.docs.some(d => d.id === raw.media.docId) ? raw.media.docId : null;
    s.media.page = Math.max(1, parseInt(raw.media.page, 10) || 1);
    s.media.visible = !!raw.media.visible && !!s.media.docId;
    s.media.pip = raw.media.pip !== false;
  }
  if (raw.bridge) {
    s.bridge.enabled = !!raw.bridge.enabled;
    s.bridge.roomId = str(raw.bridge.roomId, 40);
    s.bridge.apiKey = str(raw.bridge.apiKey, 200);
    s.bridge.messageId = str(raw.bridge.messageId, 40);
  }
  return s;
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

// ───────────────────────────── Logika timer ─────────────────────────────

const now = () => Date.now();
const cur = () => state.rundown.find(t => t.id === state.currentId) || null;
const curIndex = () => state.rundown.findIndex(t => t.id === state.currentId);
const indexOfId = id => state.rundown.findIndex(t => t.id === String(id));

function runStart() {
  const t = cur();
  if (!t || t.mode === 'tod') return;
  if (!state.timer.running) { state.timer.running = true; state.timer.startedAt = now(); }
}
function runPause() {
  const r = state.timer;
  if (r.running) { r.elapsed += Math.max(0, now() - r.startedAt); r.running = false; r.startedAt = 0; }
}
function runReset() { Object.assign(state.timer, { running: false, startedAt: 0, elapsed: 0, adjust: 0 }); }

function selectTimer(p, force) {
  let t = null;
  if (p.id) t = state.rundown.find(x => x.id === String(p.id));
  else if (hasTarget(p)) {
    const i = parseInt(p.index, 10);
    if (i >= 1) t = state.rundown[i - 1];
  }
  if (!t) throw new Error('Timer tidak ditemukan');
  if (t.id !== state.currentId || force) { state.currentId = t.id; runReset(); }
}

function step(dir, p) {
  const wasRunning = state.timer.running;
  const i = curIndex();
  const j = i < 0 ? 0 : i + dir;
  if (j < 0 || j >= state.rundown.length) throw new Error(dir > 0 ? 'Sudah timer terakhir' : 'Sudah timer pertama');
  state.currentId = state.rundown[j].id;
  runReset();
  // Kalau timer sedang berjalan, timer berikutnya langsung jalan (alur show tidak putus).
  const auto = p.autostart !== undefined ? truthy(p.autostart) : wasRunning;
  if (auto) runStart();
}

let lastAdjustMs = 0;
function adjust(sign, p) {
  const v = first(p.seconds, p.time, p.value, p.amount);
  const d = v === undefined ? 60 : Core.parseDuration(v, 's');
  if (d == null) throw new Error('Format waktu salah (contoh: 60, 1m, 1:00)');
  lastAdjustMs = d * 1000;
  state.timer.adjust += sign * d * 1000;
}

const ACTIONS = {
  start(p) { if (hasTarget(p)) selectTimer(p, true); runStart(); },
  go(p) { if (hasTarget(p)) selectTimer(p, true); runStart(); },
  pause() { runPause(); },
  toggle() { if (state.timer.running) runPause(); else runStart(); },
  reset(p) { runReset(); if (truthy(p.autostart)) runStart(); },
  next(p) { step(1, p); },
  prev(p) { step(-1, p); },
  load(p) { selectTimer(p, truthy(p.reset)); if (truthy(p.autostart)) runStart(); },
  add(p) { adjust(1, p); },
  sub(p) { adjust(-1, p); },
  set(p) {
    const t = cur();
    if (!t) throw new Error('Belum ada timer');
    const d = Core.parseDuration(first(p.time, p.seconds, p.value), 's');
    if (d == null) throw new Error('Format waktu salah (contoh: 300, 5m, 5:00)');
    t.duration = clamp(d, 0, 99 * 3600);
    if (t.mode === 'tod') t.mode = 'down';
    runReset();
  },

  message(p, from) {
    const text = str(first(p.text, p.value, ''), 300).trim();
    if (text) state.message.text = text;
    if (!state.message.text) throw new Error('Pesan masih kosong');
    if (COLORS.includes(p.color)) state.message.color = p.color;
    if (p.blink !== undefined) state.message.blink = truthy(p.blink);
    state.message.visible = true;
    state.message.from = from;
    state.message.at = now();
  },
  message_hide() { state.message.visible = false; },
  message_toggle(p, from) {
    if (!state.message.visible && !state.message.text) throw new Error('Pesan masih kosong');
    state.message.visible = !state.message.visible;
    if (state.message.visible) { state.message.from = from; state.message.at = now(); }
  },
  message_clear() { state.message.visible = false; state.message.text = ''; },

  flash(p) {
    const c = parseInt(first(p.count, p.value), 10);
    state.display.flashCount = clamp(Number.isFinite(c) ? c : 5, 1, 30);
    state.display.flashAt = now();
  },
  blackout(p) { state.display.blackout = onOff(first(p.on, p.value), state.display.blackout); },
  onair(p) { state.display.onAir = onOff(first(p.on, p.value), state.display.onAir); },
  theme(p) {
    const map = { siang: 'day', malam: 'night', otomatis: 'auto', light: 'day', dark: 'night' };
    let v = String(first(p.value, p.theme, 'toggle')).toLowerCase();
    v = map[v] || v;
    if (v === 'toggle') v = state.display.theme === 'day' ? 'night' : 'day';
    if (!['day', 'night', 'auto'].includes(v)) throw new Error('Mode layar: day / night / auto');
    state.display.theme = v;
  },
  brightness(p) {
    let v = first(p.value, p.brightness);
    const b = state.display.brightness;
    if (v === 'up' || v === '+') v = b + 10;
    else if (v === 'down' || v === '-') v = b - 10;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error('Kecerahan: angka 5–100');
    state.display.brightness = clamp(Math.round(n), 5, 100);
  },
  view(p) {
    let v = String(first(p.value, 'toggle')).toLowerCase();
    if (v === 'jam') v = 'clock';
    if (v === 'toggle') v = state.display.view === 'clock' ? 'timer' : 'clock';
    if (!['timer', 'clock'].includes(v)) throw new Error('Tampilan: timer / clock');
    state.display.view = v;
  },
  display(p) { applyDisplay(state.display, p); },
  presets(p) { state.presets = cleanPresets(p.list); },

  timer_add(p) {
    const t = cleanTimer(p);
    const i = p.after ? indexOfId(p.after) : -1;
    state.rundown.splice(i >= 0 ? i + 1 : state.rundown.length, 0, t);
    if (!state.currentId) { state.currentId = t.id; runReset(); }
    return { id: t.id };
  },
  timer_update(p) {
    const i = indexOfId(p.id);
    if (i < 0) throw new Error('Timer tidak ditemukan');
    const old = state.rundown[i];
    const t = cleanTimer(p, old);
    state.rundown[i] = t;
    if (t.id === state.currentId && t.mode !== old.mode) runReset();
  },
  timer_delete(p) {
    const i = indexOfId(p.id);
    if (i < 0) throw new Error('Timer tidak ditemukan');
    state.rundown.splice(i, 1);
    if (String(p.id) === state.currentId) {
      const n = state.rundown[Math.min(i, state.rundown.length - 1)];
      state.currentId = n ? n.id : null;
      runReset();
    }
  },
  timer_move(p) {
    const i = indexOfId(p.id);
    const j = i + (Number(p.dir) < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= state.rundown.length) return;
    const tmp = state.rundown[i];
    state.rundown[i] = state.rundown[j];
    state.rundown[j] = tmp;
  },

  // ---- Dokumen & presentasi ----
  doc_show(p) {
    const d = findDoc(p);
    if (d.status !== 'ready') throw new Error(d.status === 'converting' ? 'Dokumen masih dikonversi…' : 'Dokumen gagal diproses');
    if (state.media.docId !== d.id) { state.media.docId = d.id; state.media.page = 1; }
    if (first(p.page) !== undefined) setPage(p.page);
    state.media.visible = true;
  },
  doc_select(p) {
    const d = findDoc(p);
    if (state.media.docId !== d.id) Object.assign(state.media, { docId: d.id, page: 1, visible: false });
  },
  doc_hide() { state.media.visible = false; },
  doc_toggle() {
    if (!state.media.docId) throw new Error('Belum ada dokumen dipilih');
    state.media.visible = !state.media.visible;
  },
  doc_next() { requireDoc(); setPage(state.media.page + 1); },
  doc_prev() { requireDoc(); setPage(state.media.page - 1); },
  doc_page(p) {
    requireDoc();
    const v = first(p.page, p.value);
    if (v === undefined || !Number.isFinite(parseInt(v, 10))) throw new Error('Nomor halaman tidak valid');
    setPage(v);
  },
  doc_pip(p) { state.media.pip = onOff(first(p.on, p.value), state.media.pip); },
  doc_meta(p) {
    const d = state.docs.find(x => x.id === String(p.id));
    const n = parseInt(p.pages, 10);
    if (!d || !(n >= 1)) return;
    d.pages = Math.min(n, 9999);
    if (state.media.docId === d.id) setPage(state.media.page);
  },
  doc_delete(p) {
    const i = state.docs.findIndex(x => x.id === String(p.id));
    if (i < 0) throw new Error('Dokumen tidak ditemukan');
    const d = state.docs.splice(i, 1)[0];
    for (const f of new Set([d.src, d.file].filter(Boolean))) fs.unlink(path.join(MEDIA_DIR, f), () => {});
    if (state.media.docId === d.id) Object.assign(state.media, { docId: null, page: 1, visible: false });
  },

  bridge(p) {
    const b = state.bridge;
    if (p.enabled !== undefined) b.enabled = !!p.enabled;
    if (p.roomId !== undefined) { const r = str(p.roomId, 40).trim(); if (r !== b.roomId) b.messageId = ''; b.roomId = r; }
    if (typeof p.apiKey === 'string' && p.apiKey.trim()) b.apiKey = str(p.apiKey, 200).trim();
    if (p.clearKey) b.apiKey = '';
    setBridgeStatus(b.enabled ? 'idle' : 'off', b.enabled ? 'Aktif — menunggu perintah' : '', true);
  },
  bridge_test() { bridgeTest(); },
};

const ALIASES = {
  stop: 'pause', resume: 'start', play: 'start', previous: 'prev', back: 'prev',
  startstop: 'toggle', start_stop: 'toggle', start_or_stop: 'toggle', playpause: 'toggle',
  plus: 'add', add_time: 'add', minus: 'sub', subtract: 'sub', subtract_time: 'sub',
  select: 'load', cue: 'load', msg: 'message', show: 'message', message_show: 'message',
  hide: 'message_hide', msg_hide: 'message_hide', message_off: 'message_hide', clear: 'message_clear',
  on_air: 'onair', bright: 'brightness', mode: 'theme',
  doc_previous: 'doc_prev', doc_back: 'doc_prev', doc_goto: 'doc_page', doc_off: 'doc_hide',
  slide_next: 'doc_next', slide_prev: 'doc_prev', slide_previous: 'doc_prev', slide_page: 'doc_page',
  slide_goto: 'doc_page', slide_show: 'doc_show', slide_hide: 'doc_hide', slide_toggle: 'doc_toggle',
};

function findDoc(p) {
  let d = null;
  if (p.id) d = state.docs.find(x => x.id === String(p.id));
  else {
    const i = parseInt(first(p.index, p.value), 10);
    if (i >= 1) d = state.docs[i - 1];
    else if (state.media.docId) d = state.docs.find(x => x.id === state.media.docId);
  }
  if (!d) throw new Error('Dokumen tidak ditemukan');
  return d;
}
function requireDoc() {
  if (!state.docs.some(x => x.id === state.media.docId)) throw new Error('Belum ada dokumen dipilih');
}
function setPage(v) {
  const d = state.docs.find(x => x.id === state.media.docId);
  let n = Math.max(1, parseInt(v, 10) || 1);
  if (d && d.pages > 0) n = Math.min(n, d.pages);
  state.media.page = n;
}
function normalizeAction(a) {
  const s = String(a || '').trim().toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/^(api|stagetimer|st)\//, '')
    .replace(/^(timer|display|layar)\//, '')
    .replace(/[/\-\s]+/g, '_');
  return ALIASES[s] || s;
}

// Perintah yang boleh dipicu dari luar (QLab/OSC, HTTP GET, Companion, dll)
const EXTERNAL = new Set([
  'start', 'go', 'pause', 'toggle', 'reset', 'next', 'prev', 'load', 'add', 'sub', 'set',
  'message', 'message_hide', 'message_toggle', 'message_clear',
  'flash', 'blackout', 'onair', 'theme', 'brightness', 'view',
  'doc_show', 'doc_select', 'doc_hide', 'doc_toggle', 'doc_next', 'doc_prev', 'doc_page', 'doc_pip',
]);
const MESSAGE_ACTIONS = new Set(['message', 'message_hide', 'message_toggle', 'message_clear']);

function exec(action, params, from) {
  const p = params && typeof params === 'object' ? params : {};
  const name = normalizeAction(action);
  const fn = Object.prototype.hasOwnProperty.call(ACTIONS, name) ? ACTIONS[name] : null;
  if (!fn) return { ok: false, error: 'Perintah tidak dikenal: ' + action };
  if (from === 'HP' && !state.display.remoteControl && !MESSAGE_ACTIONS.has(name)) {
    return { ok: false, error: 'Kontrol timer dari HP sedang dinonaktifkan oleh FOH' };
  }
  let data;
  try {
    data = fn(p, from);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  state.rev++;
  broadcast();
  scheduleSave();
  if (EXTERNAL.has(name)) {
    const extra = name === 'message' ? ' "' + state.message.text + '"' : '';
    console.log(`[${new Date().toLocaleTimeString('id-ID')}] ${from.padEnd(4)} → ${name}${extra}`);
    bridgeForward(name, p);
  }
  return data ? { ok: true, data } : { ok: true };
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

function bridgeForward(action, p) {
  if (!bridgeReady()) return;
  const idx = String(curIndex() + 1);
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
    case 'add': calls.push(['add_time', { milliseconds: String(lastAdjustMs) }]); break;
    case 'sub': calls.push(['subtract_time', { milliseconds: String(lastAdjustMs) }]); break;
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
      if (!EXTERNAL.has(action)) { console.warn(`[OSC] alamat tidak dikenal: ${address}`); continue; }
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
  if (!EXTERNAL.has(action)) return sendJson(res, 404, { ok: false, error: 'Perintah tidak dikenal: ' + sub });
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
