/*!
 * Stage Timer — ubah tabel rundown (Excel / CSV / Google Sheets) menjadi daftar timer.
 *   STImport.guess(rows)               → { header, map: [field per kolom] }
 *   STImport.build(rows, header, map, opts) → { items: [...], plan: { start, end } }
 * Field: title, start, end, duration, speaker, pic, notes, '' (abaikan).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.STImport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FIELDS = [
    ['', 'Abaikan'], ['title', 'Judul segmen'], ['start', 'Jam mulai'], ['end', 'Jam selesai'], ['duration', 'Durasi'],
    ['speaker', 'Host / pengisi'], ['pic', 'PIC'], ['notes', 'Catatan / cue']
  ];
  var UNIQUE = ['title', 'start', 'end', 'duration', 'speaker', 'pic'];
  var RULES = [
    ['', /^(no|numb|nomor|urut|#)\b\.?|\b(no|numb|nomor)\.?$/],
    ['end', /\b(due|end|selesai|sampai|finish|akhir|s\/d)\b/],
    ['duration', /\b(dur|durasi|duration|lama|menit|mnt|min|minutes)\b/],
    ['start', /\b(start|mulai|jam|time|waktu|pukul)\b/],
    ['title', /\b(judul|segmen|segment|acara|title|kegiatan|agenda|lagu|song|stage|band|program|item|materi|rundown|konten|content|sesi|session)\b/],
    ['speaker', /\b(pengisi|host|talent|pembicara|speaker|artis|performer|penampil|narasumber|pengisi acara)\b/],
    ['pic', /\b(pic|penanggung jawab|kru|crew|lapor ke)\b/],
    ['notes', /\b(catatan|note|notes|cue|keterangan|ket|remark|deskripsi|description|detail|lx|led|sfx|audio|mc|pengumuman|info|vt|lighting)\b/]
  ];

  function norm(h) {
    h = String(h || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (h.length > 32) h = h.slice(-24); // judul dokumen yang tergabung ke header (Google Sheets)
    return h;
  }
  function fieldOf(h) {
    h = norm(h);
    if (!h) return null;
    for (var i = 0; i < RULES.length; i++) if (RULES[i][1].test(h)) return RULES[i][0];
    return null;
  }

  // ───────── Nilai ─────────
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  /** "14:30", "14.30", "2:30 PM", "14:30:00" → menit sejak 00:00, atau null. */
  function clockMin(v) {
    var s = String(v == null ? '' : v).trim().toLowerCase();
    var m = /^(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?\s*(am|pm)?/.exec(s);
    if (!m) {
      var f = parseFloat(s);
      if (/^0?\.\d+$/.test(s) && f < 1) return Math.round(f * 1440) % 1440; // pecahan hari (Excel)
      return null;
    }
    var h = +m[1], mi = +m[2];
    if (m[3] === 'pm' && h < 12) h += 12;
    if (m[3] === 'am' && h === 12) h = 0;
    return h < 24 && mi < 60 ? h * 60 + mi : null;
  }
  function clockText(min) { min = ((min % 1440) + 1440) % 1440; return pad(Math.floor(min / 60)) + ':' + pad(min % 60); }
  /** Rentang "14.30 - 15.00" di satu sel. */
  function range(v) {
    var m = /(\d{1,2}[:.]\d{2})\s*(?:-|–|—|s\/d|sd|to|sampai)\s*(\d{1,2}[:.]\d{2})/i.exec(String(v || ''));
    return m ? [clockMin(m[1]), clockMin(m[2])] : null;
  }
  /** Durasi → detik. fmt 'hm' = "0:30" dibaca 30 menit, 'ms' = 30 detik. Angka saja = menit. */
  function durSec(v, fmt) {
    var s = String(v == null ? '' : v).trim().toLowerCase().replace(',', '.');
    if (!s) return null;
    var m = /^(\d+):(\d{1,2}):(\d{1,2})$/.exec(s);
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3];
    m = /^(\d+)[:.](\d{2})$/.exec(s);
    if (m && s.indexOf(':') >= 0) return fmt === 'ms' ? +m[1] * 60 + +m[2] : +m[1] * 3600 + +m[2] * 60;
    var jm = /^(?:(\d+)\s*(?:j|jam|h|hr|hour)s?)?\s*(?:(\d+)\s*(?:m|mnt|menit|min|')\w*)?\s*(?:(\d+)\s*(?:d|dtk|detik|s|sec|")\w*)?$/.exec(s);
    if (jm && (jm[1] || jm[2] || jm[3])) return (+jm[1] || 0) * 3600 + (+jm[2] || 0) * 60 + (+jm[3] || 0);
    var f = parseFloat(s);
    if (!isFinite(f) || f < 0) return null;
    if (f > 0 && f < 1 && /^0?\.\d+$/.test(s)) return Math.round(f * 86400); // pecahan hari (Excel)
    return Math.round(f * 60);
  }

  // ───────── Tebak header & pemetaan kolom ─────────
  function mapFor(rows, header) {
    var width = rows.reduce(function (a, r) { return Math.max(a, (r || []).length); }, 0);
    var map = [], used = {}, c, f;
    for (c = 0; c < width; c++) {
      var label = header >= 0 ? (rows[header][c] || '') : '';
      // Header dua baris (mis. "TIME" di atas "START | DUE | DUR"): pakai baris atasnya bila kosong
      if (!label && header > 0) label = rows[header - 1][c] || '';
      f = fieldOf(label);
      if (f === null) f = '';
      if (f && UNIQUE.indexOf(f) >= 0) { if (used[f]) f = ''; else used[f] = 1; }
      map.push(f);
    }
    if (header < 0 || !used.title) {
      // Tanpa header: kolom teks pertama = judul, kolom waktu pertama = durasi
      var sample = rows.slice(header + 1, header + 21);
      for (c = 0; c < width; c++) {
        if (map[c]) continue;
        var vals = sample.map(function (r) { return String((r && r[c]) || ''); }).filter(Boolean);
        if (!vals.length) continue;
        var times = vals.filter(function (v) { return clockMin(v) !== null || /^\d+(:\d{2}){0,2}$/.test(v); }).length;
        if (times >= vals.length * 0.7) { if (!used.duration && header < 0) { map[c] = 'duration'; used.duration = 1; } }
        else if (!used.title) { map[c] = 'title'; used.title = 1; }
      }
    }
    return map;
  }
  function headerScore(row) {
    var seen = {}, score = 0;
    (row || []).forEach(function (c) {
      var f = fieldOf(c);
      if (f && !seen[f]) { seen[f] = 1; score += f === 'title' || f === 'start' || f === 'duration' ? 2 : 1; }
    });
    return score;
  }
  function guess(rows) {
    var best = -1, bestScore = 2;
    for (var r = 0; r < Math.min(rows.length, 25); r++) {
      var sc = headerScore(rows[r]);
      if (sc > bestScore) { bestScore = sc; best = r; }
    }
    return { header: best, map: mapFor(rows, best), score: best < 0 ? 0 : bestScore };
  }
  /** Sheet yang paling mirip rundown (untuk file / link dengan banyak sheet). */
  function pickSheet(sheets) {
    var best = 0, bestScore = -1;
    sheets.forEach(function (sh, i) {
      var g = guess(sh.rows);
      var hasTitle = g.map.indexOf('title') >= 0, hasTime = g.map.indexOf('start') >= 0 || g.map.indexOf('duration') >= 0;
      var items = hasTitle ? build(sh.rows, g.header, g.map).items : [];
      var timed = items.filter(function (x) { return !x.durGuess; }).length;
      var top = sh.rows.slice(0, 3).map(function (r) { return (r || []).join(' '); }).join(' ');
      var named = /rundown|run ?down|the ?day|cue ?sheet|show ?flow|susunan acara/i;
      var sc = (hasTitle && hasTime ? 1000 : 0) + (named.test(sh.name) ? 500 : 0) + (/rundown|run ?down/i.test(top) ? 300 : 0) +
        (items.length ? Math.round(100 * timed / items.length) : 0) + g.score * 2 + Math.min(timed, 60) / 10 - (items.length > 200 ? 500 : 0);
      if (sc > bestScore) { bestScore = sc; best = i; }
    });
    return best;
  }

  function labelOf(rows, header, c) {
    if (header < 0) return '';
    return String(rows[header][c] || (header > 0 ? rows[header - 1][c] : '') || '').replace(/\s+/g, ' ').trim();
  }

  function build(rows, header, map, opts) {
    opts = opts || {};
    var fmt = opts.durFormat === 'ms' ? 'ms' : 'hm';
    var out = [];
    for (var r = header + 1; r < rows.length; r++) {
      var row = rows[r] || [];
      var it = { title: '', speaker: '', pic: '', notes: '', start: null, end: null, duration: null, row: r };
      var notes = [];
      map.forEach(function (f, c) {
        var v = String(row[c] == null ? '' : row[c]).trim();
        if (!f || !v) return;
        if (f === 'title') it.title = v;
        else if (f === 'speaker') it.speaker = v;
        else if (f === 'pic') it.pic = v;
        else if (f === 'notes') { var l = labelOf(rows, header, c); notes.push(l && map.filter(function (x) { return x === 'notes'; }).length > 1 ? l + ': ' + v : v); }
        else if (f === 'start') { var rg = range(v); if (rg) { it.start = rg[0]; it.end = rg[1]; } else it.start = clockMin(v); }
        else if (f === 'end') it.end = clockMin(v);
        else if (f === 'duration') it.duration = durSec(v, fmt);
      });
      it.notes = notes.join('\n');
      if (!it.title && it.start === null && it.duration === null) continue;
      if (!it.title) continue;
      out.push(it);
    }
    // Durasi dari jam selesai, atau dari jam mulai baris berikutnya
    out.forEach(function (it, i) {
      if (it.duration === null && it.start !== null) {
        var end = it.end !== null ? it.end : (out[i + 1] && out[i + 1].start !== null ? out[i + 1].start : null);
        if (end !== null) it.duration = (((end - it.start) % 1440) + 1440) % 1440 * 60;
      }
    });
    var plan = { start: '', end: '' };
    var firstStart = out.filter(function (x) { return x.start !== null; })[0];
    if (firstStart) plan.start = clockText(firstStart.start);
    var cur = out.filter(function (x) { return /curfew|cut mutlak|hard ?time|off ?air/i.test(x.title) && x.start !== null; })[0];
    if (cur) plan.end = clockText(cur.start);
    else {
      var last = out[out.length - 1];
      if (last && last.start !== null && last.duration !== null) plan.end = clockText(last.start + Math.round(last.duration / 60));
      else if (last && last.end !== null) plan.end = clockText(last.end);
    }
    return {
      plan: plan,
      items: out.map(function (it) {
        return {
          title: it.title.slice(0, 80), speaker: it.speaker.slice(0, 80), pic: it.pic.slice(0, 80), notes: it.notes.slice(0, 1000),
          start: it.start !== null ? clockText(it.start) : '', mode: 'down',
          duration: it.duration !== null ? it.duration : 300, durGuess: it.duration === null,
          // baris yang tampak bukan segmen (durasi 0, mis. "curfew") tidak dicentang otomatis
          use: !(it.duration === 0), row: it.row
        };
      })
    };
  }

  return { FIELDS: FIELDS, guess: guess, mapFor: mapFor, pickSheet: pickSheet, build: build, durSec: durSec, clockMin: clockMin, labelOf: labelOf };
});
