/*!
 * Stage Timer — logika perintah (dipakai bersama oleh server lokal & mode online).
 * Semua fungsi bekerja pada objek state yang diberikan, tanpa I/O.
 * ES5 supaya juga jalan di browser lama.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.STEngine = factory(root.STCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  var MODES = ['down', 'up', 'tod'];
  var COLORS = ['white', 'yellow', 'green', 'red'];
  var DEFAULT_PRESETS = [
    'WRAP UP', '5 MENIT LAGI', '1 MENIT LAGI', 'WAKTU HABIS', 'LIHAT KAMERA',
    'SUARA LEBIH KERAS', 'PELAN-PELAN', 'COMMERCIAL BREAK', 'STANDBY'
  ];
  var DEFAULT_DISPLAY = {
    theme: 'night', brightness: 100, blackout: false, onAir: false, view: 'timer',
    showClock: true, showTitle: true, showSpeaker: true, showProgress: true, showNext: false,
    timezone: '', hour12: false, brand: 'MATADOR TV', remoteControl: true,
    flashAt: 0, flashCount: 0,
    // Gaya tampilan ('' = ikut mode siang/malam)
    digitColor: '', textColor: '', bgColor: '', warnColor: '', dangerColor: '', clockColor: '',
    digitScale: 100, digitWeight: 'bold',
    frame: 'none', frameColor: '#ffffff', frameWidth: 6,
    team: '', logoScale: 100,
    // Jam realtime
    clockSeconds: true, clockTz: true, clockScale: 100, clockOffset: 0,
    // Waktu habis: tulisan besar di atas hitungan lewat waktu
    timesUp: true, timesUpText: 'TIMES UP!'
  };
  // Tampilan layar panggung: timer, jam besar, atau hanya pesan (timer disembunyikan)
  var VIEWS = ['timer', 'clock', 'message'];
  var STYLE_KEYS = ['digitColor', 'textColor', 'bgColor', 'warnColor', 'dangerColor', 'clockColor', 'digitScale', 'digitWeight',
    'frame', 'frameColor', 'frameWidth', 'logoScale', 'clockSeconds', 'clockTz', 'clockScale'];
  var LOGO_SLOTS = ['event', 'team'];

  // ───────── Bantuan ─────────
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function inList(list, v) { return list.indexOf(v) >= 0; }
  function assign(t) {
    for (var i = 1; i < arguments.length; i++) {
      var s = arguments[i];
      if (s) for (var k in s) if (has(s, k)) t[k] = s[k];
    }
    return t;
  }
  function clamp(n, a, b) { return Math.min(b, Math.max(a, n)); }
  function num(v) { var n = +v; return isFinite(n) ? n : 0; }
  function str(v, max) {
    return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max);
  }
  function first() {
    for (var i = 0; i < arguments.length; i++) {
      var v = arguments[i];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return undefined;
  }
  function truthy(v) { return v === true || v === 1 || /^(1|true|on|yes|ya)$/i.test(String(v == null ? '' : v)); }
  function hasTarget(p) { return !!(p && (p.id || (p.index !== undefined && p.index !== null && p.index !== ''))); }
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
  function baseName(s) { return String(s == null ? '' : s).split(/[\\/]/).pop(); }
  // Realtime Database bisa mengembalikan array sebagai objek {0:…,1:…} dan membuang array kosong.
  function toArray(v) {
    var out = [], i;
    if (Array.isArray(v)) { for (i = 0; i < v.length; i++) if (v[i] != null) out.push(v[i]); return out; }
    if (v && typeof v === 'object') {
      var keys = Object.keys(v).filter(function (k) { return /^\d+$/.test(k); }).sort(function (a, b) { return a - b; });
      for (i = 0; i < keys.length; i++) if (v[keys[i]] != null) out.push(v[keys[i]]);
      return out;
    }
    return null;
  }

  var uidFn = function () {
    var c = typeof crypto !== 'undefined' ? crypto : null;
    var s = '';
    if (c && c.getRandomValues) {
      var a = new Uint8Array(5);
      c.getRandomValues(a);
      for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
      return s;
    }
    while (s.length < 10) s += Math.floor(Math.random() * 16).toString(16);
    return s;
  };
  function uid() { return uidFn(); }

  /** Lirik dipecah per bait: baris kosong atau baris "---" memisahkan slide. */
  function lyricSections(text) {
    var out = [], cur = [];
    String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach(function (line) {
      if (!line.trim() || /^\s*-{3,}\s*$/.test(line)) {
        if (cur.length) { out.push(cur.join('\n')); cur = []; }
      } else cur.push(line.trim());
    });
    if (cur.length) out.push(cur.join('\n'));
    return out;
  }
  function cleanLyric(text) { return str(text, 30000).replace(/\r\n?/g, '\n'); }
  function cleanAsset(a, opts) {
    if (!a || typeof a.id !== 'string' || !a.file || typeof a.file !== 'string') return null;
    if (opts && opts.docExists && !opts.docExists(baseName(a.file))) return null;
    return {
      id: a.id.slice(0, 32), file: baseName(a.file), src: baseName(a.src || a.file), mime: str(a.mime, 60),
      size: num(a.size), chunks: Math.max(0, parseInt(a.chunks, 10) || 0)
    };
  }

  // ───────── Data ─────────
  function cleanTimer(src, base) {
    var t = assign({ id: uid(), title: 'Segmen baru', speaker: '', mode: 'down', duration: 300, target: '', yellow: 60, red: 15,
      start: '', pic: '', notes: '' }, base || {});
    src = src || {};
    if (src.title !== undefined) t.title = str(src.title, 80).trim() || 'Tanpa judul';
    if (src.speaker !== undefined) t.speaker = str(src.speaker, 80).trim();
    // Untuk FOH saja (tidak tampil di layar panggung): jam mulai rencana, PIC, catatan / cue
    if (src.start !== undefined) t.start = hhmm(src.start);
    if (src.pic !== undefined) t.pic = str(src.pic, 80).trim();
    if (src.notes !== undefined) t.notes = str(src.notes, 1000).replace(/\r\n?/g, '\n').trim();
    // Script MC per segmen (hanya ada bila berisi — database online tidak menyimpan daftar kosong)
    if (src.script !== undefined) { var sc = cleanScript(src.script); if (sc.length) t.script = sc; else delete t.script; }
    if (inList(MODES, src.mode)) t.mode = src.mode;
    if (src.duration !== undefined) {
      var d = Core.parseDuration(src.duration, 's');
      if (d != null) t.duration = clamp(d, 0, 99 * 3600);
    }
    if (src.target !== undefined) t.target = hhmm(src.target);
    ['yellow', 'red'].forEach(function (k) {
      if (src[k] !== undefined) {
        var v = Core.parseDuration(src[k], 's');
        if (v != null) t[k] = clamp(v, 0, 86400);
      }
    });
    return t;
  }

  // ───────── Script MC: baris ucapan MC, cue teknis (>> … <<), aba-aba (>>>), catatan ─────────
  var SCRIPT_KINDS = ['mc', 'cue', 'aba', 'note'];
  var SHOWS_BYTES = 1000000;
  var SCRIPT_MAX = 150, SCRIPT_CHARS = 20000; // per segmen — state dikirim ke semua layar, jaga tetap ringan
  function cleanScript(list) {
    var arr = toArray(list) || [], out = [], seen = {}, total = 0;
    for (var i = 0; i < arr.length && out.length < SCRIPT_MAX && total < SCRIPT_CHARS; i++) {
      var x = arr[i];
      if (!x || typeof x !== 'object') continue;
      var text = str(x.text, Math.min(3000, SCRIPT_CHARS - total)).replace(/\r\n?/g, '\n').replace(/\s+$/, '');
      var k = inList(SCRIPT_KINDS, x.k) ? x.k : 'mc';
      var who = k === 'mc' ? str(x.who, 40).trim() : '';
      if (!text.trim() && !who) continue;
      var id = typeof x.id === 'string' && /^[\w-]{1,24}$/.test(x.id) && !seen[x.id] ? x.id : uid();
      seen[id] = true;
      total += text.length + who.length;
      out.push({ id: id, k: k, who: who, text: text });
    }
    return out;
  }

  /** Jam "H:MM" / "HH:MM(:SS)" → "HH:MM", selain itu ''. */
  function hhmm(v) {
    var m = /^\s*(\d{1,2})[:.](\d{2})/.exec(String(v == null ? '' : v));
    return m && +m[1] < 24 && +m[2] < 60 ? ('0' + m[1]).slice(-2) + ':' + m[2] : '';
  }

  // ───────── Rencana show: nama, jam mulai, batas akhir (hard time / curfew), kunci ─────────
  function defaultPlan() { return { name: '', start: '', end: '', locked: false, venue: '', date: '' }; }
  function cleanPlan(raw, base) {
    var P = assign(defaultPlan(), base || {});
    if (!raw || typeof raw !== 'object') return P;
    if (raw.name !== undefined) P.name = str(raw.name, 80).trim();
    if (raw.start !== undefined) P.start = hhmm(raw.start);
    if (raw.end !== undefined) P.end = hhmm(raw.end);
    if (raw.venue !== undefined) P.venue = str(raw.venue, 80).trim();
    if (raw.date !== undefined) P.date = str(raw.date, 60).trim();
    if (raw.locked !== undefined) P.locked = !!raw.locked;
    return P;
  }

  // ───────── Laporan show: rencana vs aktual per segmen ─────────
  var REPORT_MAX = 400;
  function cleanReportItem(x) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string') return null;
    return {
      id: x.id.slice(0, 32), title: str(x.title, 80), mode: inList(MODES, x.mode) ? x.mode : 'down',
      planned: Math.max(0, num(x.planned)), adj: num(x.adj), start: num(x.start), end: num(x.end), run: num(x.run)
    };
  }
  function cleanReport(raw) {
    var items = toArray(raw && raw.items) || [];
    return { items: items.map(cleanReportItem).filter(Boolean).slice(-REPORT_MAX), at: num(raw && raw.at) };
  }

  // ───────── Library show (disimpan & dibuka lagi, mis. "Matador Episode 12") ─────────
  var SHOWS_MAX = 40;
  function cleanShow(x) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id) return null;
    var rd = toArray(x.rundown) || [];
    return {
      id: x.id.slice(0, 32), name: str(x.name, 80).trim() || 'Tanpa nama', at: num(x.at),
      plan: cleanPlan(x.plan, { locked: false }),
      rundown: rd.slice(0, 300).map(function (t) { return cleanTimer(t, { id: typeof t.id === 'string' && t.id ? t.id.slice(0, 32) : uid() }); })
    };
  }
  function cleanRundown(list, keepIds) {
    var arr = toArray(list) || [];
    var seen = {};
    return arr.slice(0, 300).map(function (t) {
      var id = keepIds && t && typeof t.id === 'string' && t.id && !seen[t.id] ? t.id.slice(0, 32) : uid();
      seen[id] = 1;
      return cleanTimer(t, { id: id });
    });
  }

  function cleanPresets(list) {
    var arr = toArray(list);
    if (!arr) return DEFAULT_PRESETS.slice();
    return arr.map(function (x) { return str(x, 120).trim(); }).filter(Boolean).slice(0, 40);
  }

  var DISPLAY_RULES = {
    theme: function (v) { return inList(['night', 'day', 'auto'], v) ? v : undefined; },
    brightness: function (v) { var n = Number(v); return isFinite(n) && v !== '' && v !== null ? clamp(Math.round(n), 5, 100) : undefined; },
    view: function (v) { return inList(VIEWS, v) ? v : undefined; },
    timezone: function (v) { return v === '' || (typeof v === 'string' && isValidTz(v)) ? v : undefined; },
    brand: function (v) { return str(v, 40).trim(); }
  };
  ['blackout', 'onAir', 'showClock', 'showTitle', 'showSpeaker', 'showProgress', 'showNext', 'hour12', 'remoteControl',
    'clockSeconds', 'clockTz', 'timesUp'].forEach(function (k) {
    DISPLAY_RULES[k] = function (v) { return typeof v === 'boolean' ? v : undefined; };
  });
  function numRule(min, max) {
    return function (v) {
      if (v === '' || v === null || typeof v === 'boolean') return undefined;
      var n = Number(v);
      return isFinite(n) ? clamp(Math.round(n), min, max) : undefined;
    };
  }
  ['digitColor', 'textColor', 'bgColor', 'warnColor', 'dangerColor', 'clockColor', 'frameColor'].forEach(function (k) {
    DISPLAY_RULES[k] = function (v) { return v === '' || /^#[0-9a-f]{6}$/i.test(String(v)) ? String(v).toLowerCase() : undefined; };
  });
  DISPLAY_RULES.digitScale = numRule(30, 100);
  DISPLAY_RULES.digitWeight = function (v) { return inList(['bold', 'normal'], v) ? v : undefined; };
  DISPLAY_RULES.frame = function (v) { return inList(['none', 'solid', 'phase'], v) ? v : undefined; };
  DISPLAY_RULES.frameWidth = numRule(1, 20);
  DISPLAY_RULES.team = function (v) { return str(v, 40).trim(); };
  DISPLAY_RULES.timesUpText = function (v) { return str(v, 40).trim() || 'TIMES UP!'; };
  DISPLAY_RULES.logoScale = numRule(40, 250);
  DISPLAY_RULES.clockScale = numRule(40, 250);
  DISPLAY_RULES.clockOffset = numRule(-86400, 86400);
  function applyDisplay(target, src) {
    if (!src || typeof src !== 'object') return;
    for (var k in DISPLAY_RULES) {
      if (!has(DISPLAY_RULES, k) || src[k] === undefined) continue;
      var v = DISPLAY_RULES[k](src[k]);
      if (v !== undefined) target[k] = v;
    }
  }

  // ───────── Sumber video (kamera / capture card / share layar) ─────────
  var VIDEO_LAYOUTS = ['timer', 'source', 'mix'];
  var VIDEO_POS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];
  function defaultVideo() {
    return { layout: 'timer', src: null, fit: 'contain', pos: 'br', size: 24, bg: 70, title: true };
  }
  function cleanVideoSrc(v) {
    if (!v || typeof v !== 'object') return null;
    var type = v.type === 'share' ? 'share' : v.type === 'device' ? 'device' : '';
    if (!type) return null;
    var src = { type: type, label: str(v.label, 120), id: str(v.id, 64), name: str(v.name, 80) };
    if (type === 'share' && !/^[a-z0-9]{6,32}$/.test(src.id)) return null;
    return src;
  }
  function applyVideo(V, p) {
    if (p.fit !== undefined) { if (!inList(['contain', 'cover'], p.fit)) throw new Error('fit: contain / cover'); V.fit = p.fit; }
    if (p.pos !== undefined) { if (!inList(VIDEO_POS, p.pos)) throw new Error('Posisi tidak valid'); V.pos = p.pos; }
    if (p.size !== undefined && p.size !== '') V.size = clamp(Math.round(num(p.size)), 8, 90);
    if (p.bg !== undefined && p.bg !== '') V.bg = clamp(Math.round(num(p.bg)), 0, 100);
    if (p.title !== undefined) V.title = truthy(p.title);
  }
  function cleanVideo(raw) {
    var V = defaultVideo();
    if (!raw || typeof raw !== 'object') return V;
    V.src = cleanVideoSrc(raw.src);
    V.layout = inList(VIDEO_LAYOUTS, raw.layout) && V.src ? raw.layout : 'timer';
    try { applyVideo(V, { fit: inList(['contain', 'cover'], raw.fit) ? raw.fit : undefined, pos: inList(VIDEO_POS, raw.pos) ? raw.pos : undefined, size: raw.size, bg: raw.bg, title: raw.title === undefined ? undefined : !!raw.title }); } catch (e) { /* abaikan */ }
    return V;
  }

  function defaultState() {
    var rundown = [
      cleanTimer({ title: 'Opening', duration: 180 }),
      cleanTimer({ title: 'Segmen 1', duration: 600 }),
      cleanTimer({ title: 'Commercial Break', duration: 180, yellow: 30, red: 10 }),
      cleanTimer({ title: 'Segmen 2', duration: 600 }),
      cleanTimer({ title: 'Closing', duration: 120 })
    ];
    return {
      rev: 0,
      rundown: rundown,
      currentId: rundown[0].id,
      timer: { running: false, startedAt: 0, elapsed: 0, adjust: 0, done: 0 },
      message: { text: '', color: 'white', visible: false, blink: false, from: '', at: 0 },
      presets: DEFAULT_PRESETS.slice(),
      display: assign({}, DEFAULT_DISPLAY),
      docs: [],
      media: { docId: null, page: 1, visible: false, pip: true },
      logos: { event: null, team: null },
      video: defaultVideo(),
      plan: defaultPlan(),
      report: { items: [], at: 0 },
      shows: [],
      sync: { link: '' }
    };
  }

  /**
   * Rapikan state dari file (server lokal) atau dari database (mode online).
   * opts.docExists(namaFile) — server lokal: cek file media masih ada.
   * opts.cloud — data dari Realtime Database (array kosong = tidak ada).
   */
  function normalize(raw, opts) {
    opts = opts || {};
    var s = defaultState();
    if (!raw || typeof raw !== 'object') return s;
    s.rev = num(raw.rev);

    var rd = toArray(raw.rundown);
    if (rd) {
      s.rundown = rd.slice(0, 300).map(function (t) {
        return cleanTimer(t, { id: typeof t.id === 'string' && t.id ? t.id.slice(0, 32) : uid() });
      });
    } else if (opts.cloud) s.rundown = [];
    var cid = raw.currentId;
    s.currentId = s.rundown.some(function (t) { return t.id === cid; }) ? cid : (s.rundown[0] ? s.rundown[0].id : null);

    if (raw.timer) {
      s.timer = {
        running: !!raw.timer.running, startedAt: num(raw.timer.startedAt),
        elapsed: Math.max(0, num(raw.timer.elapsed)), adjust: num(raw.timer.adjust), done: Math.max(0, num(raw.timer.done))
      };
      if (s.timer.running && !s.timer.startedAt) s.timer.running = false;
    }
    if (raw.message) {
      s.message.text = str(raw.message.text, 300);
      s.message.color = inList(COLORS, raw.message.color) ? raw.message.color : 'white';
      s.message.visible = !!raw.message.visible && !!s.message.text;
      s.message.blink = !!raw.message.blink;
      s.message.from = str(raw.message.from, 16);
      s.message.at = num(raw.message.at);
    }
    if (raw.presets !== undefined) s.presets = cleanPresets(raw.presets);
    else if (opts.cloud) s.presets = [];
    if (raw.display) {
      applyDisplay(s.display, raw.display);
      if (raw.display.frameColor === '') s.display.frameColor = DEFAULT_DISPLAY.frameColor;
      s.display.flashAt = num(raw.display.flashAt);
      s.display.flashCount = clamp(Math.round(num(raw.display.flashCount)), 0, 30);
    }

    var docs = toArray(raw.docs) || [];
    s.docs = docs.filter(function (d) {
      if (!d || typeof d.id !== 'string') return false;
      if (d.kind === 'text') return typeof d.text === 'string' && lyricSections(d.text).length > 0;
      return typeof d.src === 'string' && (!opts.docExists || opts.docExists(baseName(d.src)));
    }).map(function (d) {
      if (d.kind === 'text') {
        var text = cleanLyric(d.text);
        return {
          id: d.id.slice(0, 32), name: str(d.name, 120), kind: 'text', src: '', file: '', mime: '', text: text,
          pages: lyricSections(text).length, size: text.length, chunks: 0, at: num(d.at), status: 'ready', error: ''
        };
      }
      var doc = {
        id: d.id.slice(0, 32), name: str(d.name, 120), kind: d.kind === 'image' ? 'image' : 'pdf',
        src: baseName(d.src), file: d.file ? baseName(d.file) : '', mime: str(d.mime, 60),
        pages: Math.max(0, parseInt(d.pages, 10) || 0), size: num(d.size), chunks: Math.max(0, parseInt(d.chunks, 10) || 0),
        at: num(d.at), status: d.status === 'ready' ? 'ready' : 'error', error: str(d.error, 200)
      };
      if (opts.docExists && doc.status === 'ready' && (!doc.file || !opts.docExists(doc.file))) {
        doc.status = 'error'; doc.error = 'File hilang';
      }
      if (d.status === 'converting') doc.error = 'Konversi terputus — upload ulang';
      return doc;
    });

    if (raw.media) {
      var mid = raw.media.docId;
      s.media.docId = s.docs.some(function (d) { return d.id === mid; }) ? mid : null;
      s.media.page = Math.max(1, parseInt(raw.media.page, 10) || 1);
      s.media.visible = !!raw.media.visible && !!s.media.docId;
      s.media.pip = raw.media.pip !== false;
    }
    if (raw.logos) {
      LOGO_SLOTS.forEach(function (k) { s.logos[k] = cleanAsset(raw.logos[k], opts); });
    }
    if (raw.sync) s.sync.link = str(raw.sync.link, 400);
    if (raw.video) s.video = cleanVideo(raw.video);
    if (raw.plan) s.plan = cleanPlan(raw.plan);
    if (raw.report) s.report = cleanReport(raw.report);
    var sh = toArray(raw.shows);
    if (sh) s.shows = sh.map(cleanShow).filter(Boolean).slice(0, SHOWS_MAX);
    return s;
  }

  // ───────── Logika timer ─────────
  function cur(S) {
    for (var i = 0; i < S.rundown.length; i++) if (S.rundown[i].id === S.currentId) return S.rundown[i];
    return null;
  }
  function indexOfId(S, id) {
    for (var i = 0; i < S.rundown.length; i++) if (S.rundown[i].id === String(id)) return i;
    return -1;
  }
  function curIndex(S) { return S.currentId == null ? -1 : indexOfId(S, S.currentId); }

  function runStart(S, now) {
    var t = cur(S);
    if (!t) return;
    if (t.mode === 'tod') { S.timer.done = 0; return; } // "Sampai jam…" yang ditandai selesai → live lagi
    if (!S.timer.running) { S.timer.running = true; S.timer.startedAt = now; }
  }
  function runPause(S, now) {
    var r = S.timer;
    if (r.running) { r.elapsed += Math.max(0, now - r.startedAt); r.running = false; r.startedAt = 0; }
  }
  function runReset(S) { assign(S.timer, { running: false, startedAt: 0, elapsed: 0, adjust: 0, done: 0 }); }

  function selectTimer(S, p, force) {
    var t = null;
    if (p.id) { var i = indexOfId(S, p.id); t = i >= 0 ? S.rundown[i] : null; }
    else if (hasTarget(p)) {
      var n = parseInt(p.index, 10);
      if (n >= 1) t = S.rundown[n - 1] || null;
    }
    if (!t) throw new Error('Timer tidak ditemukan');
    if (t.id !== S.currentId || force) { S.currentId = t.id; runReset(S); }
  }

  function step(S, dir, p, now) {
    var wasRunning = S.timer.running;
    var i = curIndex(S);
    var j = i < 0 ? 0 : i + dir;
    if (j < 0 || j >= S.rundown.length) throw new Error(dir > 0 ? 'Sudah timer terakhir' : 'Sudah timer pertama');
    S.currentId = S.rundown[j].id;
    runReset(S);
    // Kalau timer sedang berjalan, timer berikutnya langsung jalan (alur show tidak putus).
    var auto = p.autostart !== undefined ? truthy(p.autostart) : wasRunning;
    if (auto) runStart(S, now);
  }

  function adjust(S, sign, p, ctx) {
    var v = first(p.seconds, p.time, p.value, p.amount);
    var d = v === undefined ? 60 : Core.parseDuration(v, 's');
    if (d == null) throw new Error('Format waktu salah (contoh: 60, 1m, 1:00)');
    ctx.adjustMs = d * 1000;
    S.timer.adjust += sign * d * 1000;
  }

  function findDocById(S, id) {
    for (var i = 0; i < S.docs.length; i++) if (S.docs[i].id === String(id)) return S.docs[i];
    return null;
  }
  function findDoc(S, p) {
    var d = null;
    if (p.id) d = findDocById(S, p.id);
    else {
      var i = parseInt(first(p.index, p.value), 10);
      if (i >= 1) d = S.docs[i - 1] || null;
      else if (S.media.docId) d = findDocById(S, S.media.docId);
    }
    if (!d) throw new Error('Dokumen tidak ditemukan');
    return d;
  }
  function requireDoc(S) {
    if (!S.media.docId || !findDocById(S, S.media.docId)) throw new Error('Belum ada dokumen dipilih');
  }
  function setPage(S, v) {
    var d = S.media.docId ? findDocById(S, S.media.docId) : null;
    var n = Math.max(1, parseInt(v, 10) || 1);
    if (d && d.pages > 0) n = Math.min(n, d.pages);
    S.media.page = n;
  }

  var ACTIONS = {
    start: function (S, p, from, c) { if (hasTarget(p)) selectTimer(S, p, true); runStart(S, c.now); },
    go: function (S, p, from, c) { if (hasTarget(p)) selectTimer(S, p, true); runStart(S, c.now); },
    pause: function (S, p, from, c) { runPause(S, c.now); },
    toggle: function (S, p, from, c) { if (S.timer.running) runPause(S, c.now); else runStart(S, c.now); },
    reset: function (S, p, from, c) {
      runReset(S);
      // "Sampai jam…" mengikuti jam dinding: Ulang setelah jam target lewat = tandai selesai (lewat waktu berhenti)
      var t = cur(S);
      if (t && t.mode === 'tod') S.timer.done = c.now;
      if (truthy(p.autostart)) runStart(S, c.now);
    },
    next: function (S, p, from, c) { step(S, 1, p, c.now); },
    prev: function (S, p, from, c) { step(S, -1, p, c.now); },
    load: function (S, p, from, c) { selectTimer(S, p, truthy(p.reset)); if (truthy(p.autostart)) runStart(S, c.now); },
    add: function (S, p, from, c) { adjust(S, 1, p, c); },
    sub: function (S, p, from, c) { adjust(S, -1, p, c); },
    set: function (S, p) {
      var t = cur(S);
      if (!t) throw new Error('Belum ada timer');
      var d = Core.parseDuration(first(p.time, p.seconds, p.value), 's');
      if (d == null) throw new Error('Format waktu salah (contoh: 300, 5m, 5:00)');
      t.duration = clamp(d, 0, 99 * 3600);
      if (t.mode === 'tod') t.mode = 'down';
      runReset(S);
    },

    message: function (S, p, from, c) {
      var text = str(first(p.text, p.value, ''), 300).trim();
      if (text) S.message.text = text;
      if (!S.message.text) throw new Error('Pesan masih kosong');
      if (inList(COLORS, p.color)) S.message.color = p.color;
      if (p.blink !== undefined) S.message.blink = truthy(p.blink);
      S.message.visible = true;
      S.message.from = from;
      S.message.at = c.now;
    },
    message_hide: function (S) { S.message.visible = false; },
    message_toggle: function (S, p, from, c) {
      if (!S.message.visible && !S.message.text) throw new Error('Pesan masih kosong');
      S.message.visible = !S.message.visible;
      if (S.message.visible) { S.message.from = from; S.message.at = c.now; }
    },
    message_clear: function (S) { S.message.visible = false; S.message.text = ''; },

    flash: function (S, p, from, c) {
      var n = parseInt(first(p.count, p.value), 10);
      S.display.flashCount = clamp(isFinite(n) ? n : 5, 1, 30);
      S.display.flashAt = c.now;
    },
    blackout: function (S, p) { S.display.blackout = onOff(first(p.on, p.value), S.display.blackout); },
    onair: function (S, p) { S.display.onAir = onOff(first(p.on, p.value), S.display.onAir); },
    theme: function (S, p) {
      var map = { siang: 'day', malam: 'night', otomatis: 'auto', light: 'day', dark: 'night' };
      var v = String(first(p.value, p.theme, 'toggle')).toLowerCase();
      v = map[v] || v;
      if (v === 'toggle') v = S.display.theme === 'day' ? 'night' : 'day';
      if (!inList(['day', 'night', 'auto'], v)) throw new Error('Mode layar: day / night / auto');
      S.display.theme = v;
    },
    brightness: function (S, p) {
      var v = first(p.value, p.brightness);
      var b = S.display.brightness;
      if (v === 'up' || v === '+') v = b + 10;
      else if (v === 'down' || v === '-') v = b - 10;
      var n = Number(v);
      if (v === undefined || !isFinite(n)) throw new Error('Kecerahan: angka 5–100');
      S.display.brightness = clamp(Math.round(n), 5, 100);
    },
    view: function (S, p) {
      var v = String(first(p.value, 'toggle')).toLowerCase();
      if (v === 'jam') v = 'clock';
      if (inList(['pesan', 'msg', 'text', 'teks', 'message_only'], v)) v = 'message';
      if (v === 'toggle') v = S.display.view === 'clock' ? 'timer' : 'clock';
      // "Hanya pesan": bolak-balik pesan saja ↔ timer
      if (v === 'message_toggle') v = S.display.view === 'message' ? 'timer' : 'message';
      if (!inList(VIEWS, v)) throw new Error('Tampilan: timer / clock / message');
      S.display.view = v;
    },
    display: function (S, p) { applyDisplay(S.display, p); },
    presets: function (S, p) { S.presets = cleanPresets(p.list); },

    timer_add: function (S, p) {
      var t = cleanTimer(p);
      var i = p.after ? indexOfId(S, p.after) : -1;
      S.rundown.splice(i >= 0 ? i + 1 : S.rundown.length, 0, t);
      if (!S.currentId) { S.currentId = t.id; runReset(S); }
      return { id: t.id };
    },
    timer_update: function (S, p) {
      var i = indexOfId(S, p.id);
      if (i < 0) throw new Error('Timer tidak ditemukan');
      var old = S.rundown[i];
      var t = cleanTimer(p, old);
      S.rundown[i] = t;
      if (t.id === S.currentId && t.mode !== old.mode) runReset(S);
    },
    timer_delete: function (S, p) {
      var i = indexOfId(S, p.id);
      if (i < 0) throw new Error('Timer tidak ditemukan');
      S.rundown.splice(i, 1);
      if (String(p.id) === S.currentId) {
        var n = S.rundown[Math.min(i, S.rundown.length - 1)];
        S.currentId = n ? n.id : null;
        runReset(S);
      }
    },
    timer_move: function (S, p) {
      var i = indexOfId(S, p.id);
      var j = i + (Number(p.dir) < 0 ? -1 : 1);
      if (i < 0 || j < 0 || j >= S.rundown.length) return;
      var tmp = S.rundown[i];
      S.rundown[i] = S.rundown[j];
      S.rundown[j] = tmp;
    },

    // ---- Dokumen & presentasi ----
    doc_show: function (S, p) {
      var d = findDoc(S, p);
      if (d.status !== 'ready') throw new Error(d.status === 'converting' ? 'Dokumen masih dikonversi…' : 'Dokumen gagal diproses');
      if (S.media.docId !== d.id) { S.media.docId = d.id; S.media.page = 1; }
      if (first(p.page) !== undefined) setPage(S, p.page);
      S.media.visible = true;
    },
    doc_select: function (S, p) {
      var d = findDoc(S, p);
      if (S.media.docId !== d.id) assign(S.media, { docId: d.id, page: 1, visible: false });
    },
    doc_hide: function (S) { S.media.visible = false; },
    doc_toggle: function (S) {
      if (!S.media.docId) throw new Error('Belum ada dokumen dipilih');
      S.media.visible = !S.media.visible;
    },
    doc_next: function (S) { requireDoc(S); setPage(S, S.media.page + 1); },
    doc_prev: function (S) { requireDoc(S); setPage(S, S.media.page - 1); },
    doc_page: function (S, p) {
      requireDoc(S);
      var v = first(p.page, p.value);
      if (v === undefined || !isFinite(parseInt(v, 10))) throw new Error('Nomor halaman tidak valid');
      setPage(S, v);
    },
    doc_pip: function (S, p) { S.media.pip = onOff(first(p.on, p.value), S.media.pip); },
    doc_meta: function (S, p) {
      var d = findDocById(S, p.id);
      var n = parseInt(p.pages, 10);
      if (!d || !(n >= 1)) return;
      d.pages = Math.min(n, 9999);
      if (S.media.docId === d.id) setPage(S, S.media.page);
    },
    doc_delete: function (S, p, from, c) {
      var i = -1;
      for (var k = 0; k < S.docs.length; k++) if (S.docs[k].id === String(p.id)) i = k;
      if (i < 0) throw new Error('Dokumen tidak ditemukan');
      var d = S.docs.splice(i, 1)[0];
      if (d.kind !== 'text') c.removedDocs.push(d);
      if (S.media.docId === d.id) assign(S.media, { docId: null, page: 1, visible: false });
    },
    // Hapus semua dokumen & lirik (mengosongkan memori).
    doc_clear: function (S, p, from, c) {
      if (!S.docs.length) throw new Error('Daftar dokumen sudah kosong');
      S.docs.forEach(function (d) { if (d.kind !== 'text') c.removedDocs.push(d); });
      S.docs = [];
      assign(S.media, { docId: null, page: 1, visible: false });
    },
    // Lirik lagu: buat baru (tanpa id) atau ubah (dengan id).
    lyric_save: function (S, p, from, c) {
      var text = cleanLyric(p.text);
      var secs = lyricSections(text);
      if (!secs.length) throw new Error('Lirik masih kosong');
      var name = str(p.name, 120).trim() || secs[0].split('\n')[0].slice(0, 60);
      if (p.id) {
        var d = findDocById(S, p.id);
        if (!d || d.kind !== 'text') throw new Error('Lirik tidak ditemukan');
        assign(d, { name: name, text: text, pages: secs.length, size: text.length });
        if (S.media.docId === d.id) setPage(S, S.media.page);
        return { id: d.id };
      }
      var id = uid();
      S.docs.push({
        id: id, name: name, kind: 'text', src: '', file: '', mime: '', text: text,
        pages: secs.length, size: text.length, chunks: 0, at: c.now, status: 'ready', error: ''
      });
      return { id: id };
    },
    // Logo acara / tim (mode online: file sudah diunggah ke database).
    logo_set: function (S, p, from, c) {
      if (!c.cloud) throw new Error('Perintah tidak dikenal: logo_set');
      if (!inList(LOGO_SLOTS, p.slot)) throw new Error('Slot logo tidak valid');
      var id = str(p.id, 32);
      if (!/^[a-z0-9]{8,32}$/.test(id)) throw new Error('ID logo tidak valid');
      if (S.logos[p.slot]) c.removedDocs.push(S.logos[p.slot]);
      S.logos[p.slot] = { id: id, file: id, src: id, mime: str(p.mime, 60), size: num(p.size), chunks: Math.max(0, parseInt(p.chunks, 10) || 0) };
    },
    logo_clear: function (S, p, from, c) {
      if (!inList(LOGO_SLOTS, p.slot)) throw new Error('Slot logo tidak valid');
      if (S.logos[p.slot]) c.removedDocs.push(S.logos[p.slot]);
      S.logos[p.slot] = null;
    },
    // Tampilan output: timer saja / sumber video saja / video + timer (mix)
    video_layout: function (S, p) {
      var map = { video: 'source', sumber: 'source', camera: 'source', kamera: 'source', overlay: 'mix', campur: 'mix', normal: 'timer' };
      var v = String(first(p.value, p.layout, 'toggle')).toLowerCase();
      v = map[v] || v;
      if (v === 'toggle') v = S.video.layout === 'timer' ? 'source' : 'timer';
      if (!inList(VIDEO_LAYOUTS, v)) throw new Error('Tampilan: timer / source / mix');
      if (v !== 'timer' && !S.video.src) throw new Error('Pilih sumber video dulu');
      S.video.layout = v;
    },
    video_source: function (S, p) {
      if (p.clear || p.type === '' || p.type === null) { S.video.src = null; S.video.layout = 'timer'; return; }
      var src = cleanVideoSrc(p);
      if (!src) throw new Error('Sumber video tidak valid');
      S.video.src = src;
      if (p.layout !== undefined && inList(VIDEO_LAYOUTS, p.layout)) S.video.layout = p.layout;
    },
    video_overlay: function (S, p) { applyVideo(S.video, p); },
    style_reset: function (S) {
      STYLE_KEYS.forEach(function (k) { S.display[k] = DEFAULT_DISPLAY[k]; });
    },
    // ---- Rencana show & kunci ----
    lock: function (S, p) { S.plan.locked = onOff(first(p.on, p.value), S.plan.locked); },
    plan: function (S, p) {
      var locked = S.plan.locked;
      S.plan = cleanPlan({ name: p.name, start: p.start, end: p.end, venue: p.venue, date: p.date }, S.plan);
      S.plan.locked = locked;
    },
    // Kembalikan rundown (batalkan / pulihkan cadangan). p.timer hanya dipakai bila timer aktifnya sama.
    restore: function (S, p) {
      if (!toArray(p.rundown)) throw new Error('Data rundown tidak valid');
      var prev = S.currentId;
      S.rundown = cleanRundown(p.rundown, true);
      var cid = String(first(p.currentId, prev, ''));
      S.currentId = S.rundown.some(function (t) { return t.id === cid; }) ? cid : (S.rundown[0] ? S.rundown[0].id : null);
      var T = p.timer;
      if (T && typeof T === 'object' && S.currentId === cid) {
        S.timer = { running: !!T.running, startedAt: num(T.startedAt), elapsed: Math.max(0, num(T.elapsed)), adjust: num(T.adjust), done: Math.max(0, num(T.done)) };
        if (S.timer.running && !S.timer.startedAt) S.timer.running = false;
      } else if (S.currentId !== prev) runReset(S);
      if (p.plan && typeof p.plan === 'object') {
        var locked = S.plan.locked;
        S.plan = cleanPlan(p.plan);
        S.plan.locked = locked;
      }
    },
    // Batalkan perubahan timer saja (tambah / kurangi waktu, pindah segmen, ulang) — tetap bisa saat show dikunci.
    // Script MC satu segmen (seluruh baris). Tetap bisa saat show dikunci: naskah sering berubah saat show.
    script_set: function (S, p) {
      var i = indexOfId(S, p.id);
      if (i < 0) throw new Error('Segmen tidak ditemukan');
      var sc = cleanScript(p.script);
      if (sc.length) S.rundown[i].script = sc; else delete S.rundown[i].script;
      return { count: sc.length };
    },
    restore_timer: function (S, p) {
      var cid = String(p.currentId || '');
      if (indexOfId(S, cid) < 0) throw new Error('Timer itu sudah tidak ada di rundown');
      var T = p.timer && typeof p.timer === 'object' ? p.timer : {};
      S.currentId = cid;
      S.timer = { running: !!T.running, startedAt: num(T.startedAt), elapsed: Math.max(0, num(T.elapsed)), adjust: num(T.adjust), done: Math.max(0, num(T.done)) };
      if (S.timer.running && !S.timer.startedAt) S.timer.running = false;
    },
    // Impor rundown dari Excel / CSV / Google Sheets (baris sudah dipetakan di controller).
    rundown_import: function (S, p) {
      var items = cleanRundown(p.items, false);
      if (!items.length) throw new Error('Tidak ada baris yang bisa diimpor');
      if (p.mode === 'append') {
        if (S.rundown.length + items.length > 300) throw new Error('Rundown maksimal 300 timer');
        S.rundown = S.rundown.concat(items);
        if (!S.currentId) { S.currentId = items[0].id; runReset(S); }
      } else {
        S.rundown = items;
        S.currentId = items[0].id;
        runReset(S);
      }
      if (p.plan && typeof p.plan === 'object') S.plan = cleanPlan({ name: p.plan.name, start: p.plan.start, end: p.plan.end }, S.plan);
      return { count: items.length };
    },
    // ---- Library show ----
    show_save: function (S, p, from, c) {
      var name = str(first(p.name, S.plan.name, ''), 80).trim() || 'Show tanpa nama';
      var i = -1, k;
      for (k = 0; k < S.shows.length; k++) {
        if ((p.id && S.shows[k].id === String(p.id)) || (!p.id && S.shows[k].name.toLowerCase() === name.toLowerCase())) i = k;
      }
      if (i < 0 && S.shows.length >= SHOWS_MAX) throw new Error('Library penuh (maks ' + SHOWS_MAX + ' show) — hapus show lama dulu');
      var sh = cleanShow({ id: i >= 0 ? S.shows[i].id : uid(), name: name, at: c.now, plan: assign({}, S.plan, { name: name }), rundown: S.rundown });
      var rest = S.shows.filter(function (x, k) { return k !== i; });
      if (JSON.stringify(rest).length + JSON.stringify(sh).length > SHOWS_BYTES) {
        throw new Error('Library terlalu besar — hapus show lama dulu (naskah MC ikut tersimpan di library)');
      }
      S.shows = rest;
      S.shows.unshift(sh);
      if (!S.plan.name) S.plan.name = name;
      return { id: sh.id, updated: i >= 0 };
    },
    show_open: function (S, p) {
      var sh = null;
      for (var k = 0; k < S.shows.length; k++) if (S.shows[k].id === String(p.id)) sh = S.shows[k];
      if (!sh) throw new Error('Show tidak ditemukan');
      S.rundown = cleanRundown(sh.rundown, true);
      S.currentId = S.rundown[0] ? S.rundown[0].id : null;
      runReset(S);
      S.plan = cleanPlan(sh.plan, { locked: false });
      S.plan.name = sh.name;
      return { count: S.rundown.length };
    },
    show_delete: function (S, p) {
      var n = S.shows.length;
      S.shows = S.shows.filter(function (x) { return x.id !== String(p.id); });
      if (S.shows.length === n) throw new Error('Show tidak ditemukan');
    },
    report_reset: function (S, p, from, c) { S.report = { items: [], at: c.now }; },

    // Mode online: file sudah diunggah ke database, lalu didaftarkan di sini.
    doc_add: function (S, p, from, c) {
      if (!c.cloud) throw new Error('Perintah tidak dikenal: doc_add');
      var id = str(p.id, 32);
      if (!/^[a-z0-9]{8,32}$/.test(id)) throw new Error('ID dokumen tidak valid');
      if (findDocById(S, id)) throw new Error('Dokumen sudah ada');
      var kind = p.kind === 'image' ? 'image' : 'pdf';
      S.docs.push({
        id: id, name: str(p.name, 120).trim() || 'dokumen', kind: kind, src: id, file: id, mime: str(p.mime, 60),
        pages: kind === 'image' ? 1 : 0, size: num(p.size), chunks: Math.max(0, parseInt(p.chunks, 10) || 0),
        at: c.now, status: 'ready', error: ''
      });
      return { id: id };
    }
  };

  var ALIASES = {
    stop: 'pause', resume: 'start', play: 'start', previous: 'prev', back: 'prev',
    startstop: 'toggle', start_stop: 'toggle', start_or_stop: 'toggle', playpause: 'toggle',
    plus: 'add', add_time: 'add', minus: 'sub', subtract: 'sub', subtract_time: 'sub',
    select: 'load', cue: 'load', msg: 'message', show: 'message', message_show: 'message',
    hide: 'message_hide', msg_hide: 'message_hide', message_off: 'message_hide', clear: 'message_clear',
    on_air: 'onair', bright: 'brightness', mode: 'theme',
    doc_previous: 'doc_prev', doc_back: 'doc_prev', doc_goto: 'doc_page', doc_off: 'doc_hide',
    slide_next: 'doc_next', slide_prev: 'doc_prev', slide_previous: 'doc_prev', slide_page: 'doc_page',
    video: 'video_layout', layout: 'video_layout', output: 'video_layout',
    slide_goto: 'doc_page', slide_show: 'doc_show', slide_hide: 'doc_hide', slide_toggle: 'doc_toggle'
  };
  function normalizeAction(a) {
    var s = String(a || '').trim().toLowerCase()
      .replace(/^\/+|\/+$/g, '')
      .replace(/^(api|stagetimer|st)\//, '')
      .replace(/^(timer|display|layar)\//, '')
      .replace(/[/\-\s]+/g, '_');
    return has(ALIASES, s) ? ALIASES[s] : s;
  }

  // Perintah yang boleh dipicu dari luar (QLab/OSC, HTTP, Companion, dll)
  var EXTERNAL = [
    'start', 'go', 'pause', 'toggle', 'reset', 'next', 'prev', 'load', 'add', 'sub', 'set',
    'message', 'message_hide', 'message_toggle', 'message_clear',
    'flash', 'blackout', 'onair', 'theme', 'brightness', 'view',
    'doc_show', 'doc_select', 'doc_hide', 'doc_toggle', 'doc_next', 'doc_prev', 'doc_page', 'doc_pip',
    'video_layout'
  ];
  var MESSAGE_ACTIONS = ['message', 'message_hide', 'message_toggle', 'message_clear'];
  // Saat show dikunci: rundown & dokumen tidak bisa diubah / dihapus (timer, pesan & layar tetap bisa).
  var LOCKED = ['timer_add', 'timer_update', 'timer_delete', 'timer_move', 'restore', 'rundown_import', 'show_open',
    'doc_delete', 'doc_clear'];

  // ───────── Catatan laporan show (otomatis setiap kali segmen dimulai / ditinggalkan) ─────────
  function segEl(T, now) { return Math.max(0, num(T.elapsed) + (T.running ? Math.max(0, now - T.startedAt) : 0)); }
  function lastOpen(R) { var x = R.items[R.items.length - 1]; return x && !x.end ? x : null; }
  function closeItem(R, it, addMs, now) {
    it.run += addMs;
    it.end = now;
    // Pindah segmen tak sengaja (< 5 detik) tidak dicatat
    if (it.end - it.start < 5000 && it.run < 5000 && R.items[R.items.length - 1] === it) R.items.pop();
  }
  var REPORT_GAP = 6 * 3600 * 1000;
  function trackReport(S, b, now) {
    var R = S.report, open = lastOpen(R);
    var bEl = segEl(b.timer, now);
    var switched = S.currentId !== b.id;
    if (open) {
      if (open.id !== b.id) { closeItem(R, open, 0, now); open = null; }
      else if (switched) { closeItem(R, open, bEl, now); open = null; }
      else open.run += bEl - segEl(S.timer, now); // ulang / batalkan: aktual = run + waktu berjalan sekarang
    }
    var t = cur(S);
    if (t && S.timer.running && !open) {
      var last = R.items[R.items.length - 1];
      if (last && last.id === t.id && now - last.end < 30000) {
        last.end = 0;
        last.run -= segEl(S.timer, now);
        open = last;
      } else {
        // show baru (mis. hari berikutnya): laporan lama tidak dicampur bila tidak ada aktivitas > 6 jam
        if (last && last.end && now - last.end > REPORT_GAP) { R.items = []; R.at = 0; }
        open = { id: t.id, title: t.title, mode: t.mode, planned: t.duration, adj: 0, start: now, end: 0, run: 0 };
        R.items.push(open);
        if (R.items.length > REPORT_MAX) R.items.shift();
        if (!R.at) R.at = now;
      }
    }
    if (open && t && open.id === t.id) {
      open.title = t.title; open.mode = t.mode; open.planned = t.duration; open.adj = Math.round(S.timer.adjust / 1000);
    }
  }
  function isExternal(name) { return inList(EXTERNAL, name); }

  /**
   * Jalankan satu perintah pada state S (diubah langsung).
   * opts: { now, cloud, extra: { nama: fn(S, p, from, ctx) } }
   * Hasil: { ok, error?, data?, name, adjustMs, removedDocs }
   */
  function exec(S, action, params, from, opts) {
    opts = opts || {};
    var p = params && typeof params === 'object' ? params : {};
    var name = normalizeAction(action);
    var extra = opts.extra || {};
    var fn = has(extra, name) ? extra[name] : has(ACTIONS, name) ? ACTIONS[name] : null;
    if (!fn) return { ok: false, error: 'Perintah tidak dikenal: ' + action, name: name };
    if (from === 'HP' && !S.display.remoteControl && !inList(MESSAGE_ACTIONS, name)) {
      return { ok: false, error: 'Kontrol timer dari HP sedang dinonaktifkan oleh FOH', name: name };
    }
    if (S.plan && S.plan.locked && inList(LOCKED, name)) {
      return { ok: false, error: 'Show terkunci — buka kunci dulu untuk mengubah rundown / dokumen', name: name, locked: true };
    }
    var ctx = { now: opts.now != null ? opts.now : Date.now(), cloud: !!opts.cloud, adjustMs: 0, removedDocs: [] };
    var before = { id: S.currentId, timer: assign({}, S.timer) };
    var data;
    try {
      data = fn(S, p, from, ctx);
      if (S.report) trackReport(S, before, ctx.now);
    } catch (e) {
      return { ok: false, error: e.message, name: name };
    }
    S.rev = (S.rev || 0) + 1;
    return { ok: true, data: data, name: name, adjustMs: ctx.adjustMs, removedDocs: ctx.removedDocs };
  }

  return {
    MODES: MODES, COLORS: COLORS, DEFAULT_PRESETS: DEFAULT_PRESETS, DEFAULT_DISPLAY: DEFAULT_DISPLAY,
    STYLE_KEYS: STYLE_KEYS, VIDEO_POS: VIDEO_POS, defaultVideo: defaultVideo, LOGO_SLOTS: LOGO_SLOTS, lyricSections: lyricSections, cleanAsset: cleanAsset,
    EXTERNAL: EXTERNAL,
    setUid: function (fn) { uidFn = fn; },
    uid: uid, str: str, first: first, truthy: truthy, hasTarget: hasTarget, toArray: toArray,
    cleanTimer: cleanTimer, cleanScript: cleanScript, hhmm: hhmm, segEl: segEl, LOCKED: LOCKED, applyDisplay: applyDisplay, defaultState: defaultState, normalize: normalize,
    cur: cur, curIndex: curIndex,
    normalizeAction: normalizeAction, isExternal: isExternal, exec: exec
  };
});
