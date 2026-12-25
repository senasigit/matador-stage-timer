/*!
 * Stage Timer — modul inti.
 * Dipakai bersama oleh server (Node.js) dan semua halaman browser, supaya
 * perhitungan waktu di controller, layar panggung, dan HP selalu identik.
 * Ditulis dengan JavaScript sederhana (ES5) agar tetap jalan di browser TV lama.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.STCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Singkatan zona waktu Indonesia
  var TZ_ABBR = {
    'Asia/Jakarta': 'WIB',
    'Asia/Pontianak': 'WIB',
    'Asia/Makassar': 'WITA',
    'Asia/Jayapura': 'WIT'
  };

  var dtfCache = {};
  var offCache = {};
  var nameCache = {};
  var dateFmtCache = {};

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function localOffset(now) { return -new Date(now).getTimezoneOffset() * 60000; }

  /** Selisih (ms) antara jam dinding di zona `tz` dan UTC pada waktu `now`. */
  function tzOffset(tz, now) {
    if (!tz) return localOffset(now);
    var minute = Math.floor(now / 60000);
    var c = offCache[tz];
    if (c && c.min === minute) return c.off;
    var off;
    try {
      var f = dtfCache[tz] || (dtfCache[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hour12: false,
        year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric'
      }));
      var parts = f.formatToParts(new Date(now));
      var v = {};
      for (var i = 0; i < parts.length; i++) v[parts[i].type] = parts[i].value;
      var asUTC = Date.UTC(+v.year, +v.month - 1, +v.day, (+v.hour) % 24, +v.minute, +v.second);
      off = asUTC - Math.floor(now / 1000) * 1000;
      if (!isFinite(off)) throw new Error('tz');
    } catch (e) {
      off = localOffset(now);
    }
    offCache[tz] = { min: minute, off: off };
    return off;
  }

  /** Jam dinding (jam, menit, detik, tanggal) di zona `tz`. */
  function wall(now, tz) {
    var d = new Date(now + tzOffset(tz, now));
    return {
      y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(),
      h: d.getUTCHours(), m: d.getUTCMinutes(), s: d.getUTCSeconds()
    };
  }

  function formatClock(now, tz, hour12, withSeconds) {
    var w = wall(now, tz);
    var h = w.h;
    var suffix = '';
    if (hour12) { suffix = h < 12 ? ' AM' : ' PM'; h = h % 12 || 12; }
    return (hour12 ? String(h) : pad(h)) + ':' + pad(w.m) +
      (withSeconds === false ? '' : ':' + pad(w.s)) + suffix;
  }

  /** Tanggal panjang berbahasa Indonesia, mis. "Senin, 21 Desember 2026". */
  function formatDate(now, tz) {
    try {
      var key = tz || '_local';
      var f = dateFmtCache[key] || (dateFmtCache[key] = new Intl.DateTimeFormat('id-ID', tz ? {
        timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
      } : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
      return f.format(new Date(now));
    } catch (e) {
      return '';
    }
  }

  /** Label zona waktu: WIB / WITA / WIT, atau singkatan internasional. */
  function tzLabel(tz) {
    if (!tz) return '';
    if (TZ_ABBR[tz]) return TZ_ABBR[tz];
    if (nameCache[tz] != null) return nameCache[tz];
    var name = '';
    try {
      var p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date());
      for (var i = 0; i < p.length; i++) if (p[i].type === 'timeZoneName') name = p[i].value;
    } catch (e) { /* abaikan */ }
    nameCache[tz] = name;
    return name;
  }

  /** Waktu target (epoch ms) untuk jam "HH:MM" di zona `tz`, paling dekat dengan `now`. */
  function todTarget(hhmm, tz, now) {
    var m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    var off = tzOffset(tz, now);
    var w = new Date(now + off);
    var t = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), +m[1], +m[2], +(m[3] || 0)) - off;
    if (now - t > 43200000) t += 86400000;       // sudah lewat > 12 jam → besok
    else if (t - now > 43200000) t -= 86400000;  // > 12 jam lagi → anggap kemarin (lewat waktu)
    return t;
  }

  /** Detik → "MM:SS" atau "H:MM:SS". */
  function formatDur(sec, forceHours) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    return (h > 0 || forceHours) ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  }

  /**
   * Baca durasi dari teks bebas → detik.
   * "5:00" "1:30:00" "90s" "5m" "1h30m" "5 menit" "45 detik".
   * Angka polos dibaca sebagai detik, atau menit bila bare === 'm'.
   */
  function parseDuration(input, bare) {
    if (input === null || input === undefined) return null;
    var mult = bare === 'm' ? 60 : 1;
    if (typeof input === 'number') return isFinite(input) && input >= 0 ? Math.round(input * mult) : null;
    var s = String(input).trim().toLowerCase().replace(/,/g, '.');
    if (!s) return null;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * mult);
    if (/^\d*(:\d*){1,2}$/.test(s)) {
      var p = s.split(':');
      for (var i = 0; i < p.length; i++) p[i] = p[i] === '' ? 0 : parseInt(p[i], 10);
      return p.length === 2 ? p[0] * 60 + p[1] : p[0] * 3600 + p[1] * 60 + p[2];
    }
    var r = /^(?:(\d+(?:\.\d+)?)\s*(?:h|j|jam)\s*)?(?:(\d+(?:\.\d+)?)\s*(?:m|min|mnt|menit)\s*)?(?:(\d+(?:\.\d+)?)\s*(?:s|d|dtk|detik|sec)\s*)?$/.exec(s);
    if (r && (r[1] || r[2] || r[3])) {
      return Math.round((+(r[1] || 0)) * 3600 + (+(r[2] || 0)) * 60 + (+(r[3] || 0)));
    }
    return null;
  }

  /** Koreksi jam (detik → ms) agar sama dengan jam house / OB van. */
  function clockOffset(state) {
    var o = state && state.display ? +state.display.clockOffset : 0;
    return isFinite(o) ? o * 1000 : 0;
  }
  /** Waktu "jam dinding" yang ditampilkan (waktu nyata + koreksi). */
  function wallNow(state, now) { return now + clockOffset(state); }

  function effectiveTz(state) {
    return (state && state.display && state.display.timezone) || (state && state.serverTz) || '';
  }

  /** Mode siang? (theme 'auto' = siang pukul 06:00–17:59 waktu lokasi). */
  function isDay(display, now, tz) {
    var t = display && display.theme;
    if (t === 'day') return true;
    if (t === 'auto') { var h = wall(now, tz).h; return h >= 6 && h < 18; }
    return false;
  }

  /**
   * Hitung tampilan timer saat ini.
   * phase: normal | yellow | red | over
   */
  function computeView(state, now, tz) {
    var list = (state && state.rundown) || [];
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === state.currentId) { idx = i; break; }
    var t = idx >= 0 ? list[idx] : null;
    var run = (state && state.timer) || {};
    var v = {
      index: idx, count: list.length, timer: t,
      next: idx >= 0 ? (list[idx + 1] || null) : null,
      running: !!run.running, live: false, ready: true, done: false,
      phase: 'normal', text: '--:--', progress: null,
      remaining: 0, elapsed: 0, total: 0, overSec: 0, endsAt: null
    };
    if (!t) return v;

    var elapsed = (run.elapsed || 0) + (run.running ? Math.max(0, now - (run.startedAt || now)) : 0);
    var adjust = run.adjust || 0;
    var total;
    var remaining;

    if (t.mode === 'tod') {
      var off = clockOffset(state);
      var tgt = todTarget(t.target, tz, now + off);
      v.live = true;
      v.running = tgt != null;
      total = 0;
      remaining = tgt == null ? 0 : tgt + adjust - (now + off);
      v.endsAt = tgt == null ? null : tgt + adjust - off;
      // Ditandai selesai (Ulang) setelah jam target lewat: tidak dihitung lewat waktu lagi sampai jam target berikutnya
      if (run.done && v.endsAt != null && v.endsAt <= run.done + 1000) { v.done = true; v.live = false; v.running = false; remaining = 0; }
    } else {
      total = Math.max(0, (t.duration || 0) * 1000 + adjust);
      remaining = total - elapsed;
      v.endsAt = now + remaining;
    }

    var left = remaining > 0 ? Math.ceil(remaining / 1000) : 0;
    var over = remaining <= 0 ? Math.floor(-remaining / 1000) : 0;
    var limited = t.mode !== 'up' || total > 0;
    var phase = 'normal';
    if (limited && (t.mode !== 'tod' || v.running)) {
      if (remaining <= 0) phase = 'over';
      else if (left <= (t.red || 0)) phase = 'red';
      else if (left <= (t.yellow || 0)) phase = 'yellow';
    }

    var longFmt = total >= 3600000;
    if (t.mode === 'up') v.text = formatDur(Math.floor(elapsed / 1000), longFmt);
    else v.text = (over > 0 ? '+' : '') + formatDur(remaining > 0 ? left : over, longFmt);

    v.phase = phase;
    v.remaining = remaining;
    v.elapsed = elapsed;
    v.total = total;
    v.overSec = over;
    v.progress = total > 0 ? Math.min(1, Math.max(0, elapsed / total)) : null;
    v.ready = t.mode !== 'tod' && !run.running && elapsed === 0;
    return v;
  }

  return {
    TZ_ABBR: TZ_ABBR,
    pad: pad,
    tzOffset: tzOffset,
    wall: wall,
    formatClock: formatClock,
    formatDate: formatDate,
    tzLabel: tzLabel,
    todTarget: todTarget,
    formatDur: formatDur,
    parseDuration: parseDuration,
    effectiveTz: effectiveTz,
    isDay: isDay,
    clockOffset: clockOffset,
    wallNow: wallNow,
    computeView: computeView
  };
});
