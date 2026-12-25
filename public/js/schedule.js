/*!
 * Stage Timer — jadwal: jam rencana vs perkiraan per segmen, dan offset (telat / lebih cepat dari rencana).
 *   STSchedule.compute(S, now, tz) → { rows: [{ planned, start, end, status }], offset, plannedEnd, expectedEnd, index }
 * Semua waktu dalam epoch ms "waktu dinding" (sudah termasuk koreksi jam layar).
 * planned = jam mulai rencana (dari jam mulai segmen, atau jam mulai show + durasi sebelumnya), null bila tidak ada.
 * offset (detik): + = telat dari rencana, − = lebih cepat. null bila tidak ada jam rencana.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.STSchedule = factory(root.STCore);
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  function toMin(h) { var m = /^(\d{1,2}):(\d{2})/.exec(h || ''); return m ? +m[1] * 60 + +m[2] : null; }
  function hm(m) {
    if (m == null) return '';
    m = ((Math.round(m) % 1440) + 1440) % 1440;
    return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2);
  }
  /** Jam rencana tiap segmen dalam menit sejak 00:00 (bisa > 1440 bila lewat tengah malam). */
  function plannedMinutes(rd, plan) {
    var clk = plan && plan.start ? toMin(plan.start) : null, prev = null;
    return rd.map(function (t) {
      var at = t.start ? toMin(t.start) : clk;
      if (at !== null && prev !== null) { while (at < prev - 60) at += 1440; } // lewat tengah malam
      if (at !== null) prev = at;
      if (t.mode === 'tod' && t.target) { var tg = toMin(t.target); if (at !== null) { while (tg < at) tg += 1440; } clk = tg; }
      else if (at !== null) clk = at + t.duration / 60;
      return at;
    });
  }

  function compute(S, now, tz) {
    var off = C.clockOffset(S), wall = now + off;
    var v = C.computeView(S, now, tz);
    var rd = S.rundown || [], idx = v.index;
    var pm = plannedMinutes(rd, S.plan);
    // Jangkar: jam rencana pertama → epoch terdekat dengan sekarang, lalu sisanya relatif terhadapnya
    var firstI = -1;
    for (var k = 0; k < pm.length; k++) if (pm[k] !== null) { firstI = k; break; }
    var anchor = firstI >= 0 ? C.todTarget(hm(pm[firstI]), tz, wall) : null;
    var planned = pm.map(function (m) { return m === null || anchor === null ? null : anchor + (m - pm[firstI]) * 60000; });

    var items = (S.report && S.report.items) || [];
    function lastLog(id) { for (var i = items.length - 1; i >= 0; i--) if (items[i].id === id) return items[i]; return null; }

    var rows = [], prevEnd = null, curEnd = null;
    for (var i = 0; i < rd.length; i++) {
      var t = rd[i], r = { planned: planned[i], start: null, end: null, status: i < idx ? 'done' : i === idx ? 'now' : 'next' };
      if (i < idx) {
        var L = lastLog(t.id);
        if (L) { r.start = L.start + off; r.end = (L.end || now) + off; }
        else r.status = 'skip';
      } else if (i === idx) {
        var open = items.length && !items[items.length - 1].end && items[items.length - 1].id === t.id ? items[items.length - 1] : null;
        var started = v.running || v.elapsed > 0;
        r.start = open ? open.start + off : started ? wall - v.elapsed * 1000 : wall;
        r.end = t.mode === 'up' && !v.total ? wall : v.endsAt != null ? v.endsAt + off : wall;
        curEnd = r.end;
      } else {
        r.start = prevEnd != null ? prevEnd : planned[i];
        if (r.start != null) {
          if (t.mode === 'tod') { var tg = C.todTarget(t.target, tz, r.start); r.end = tg ? Math.max(r.start, tg) : r.start; }
          else r.end = r.start + t.duration * 1000;
        }
      }
      if (r.end != null && i >= idx) prevEnd = r.end;
      rows.push(r);
    }
    var cur = rd[idx], offset = null, plannedEnd = null;
    if (cur && planned[idx] != null && curEnd != null) {
      plannedEnd = cur.mode === 'tod' ? C.todTarget(cur.target, tz, wall) : planned[idx] + cur.duration * 1000;
      if (plannedEnd != null) offset = Math.round((curEnd - plannedEnd) / 1000);
    }
    var lastPlanned = null;
    for (k = rd.length - 1; k >= 0; k--) if (planned[k] != null) { lastPlanned = rd[k].mode === 'tod' ? C.todTarget(rd[k].target, tz, wall) : planned[k] + rd[k].duration * 1000; break; }
    return { rows: rows, offset: offset, index: idx, plannedEnd: lastPlanned, expectedEnd: prevEnd, view: v };
  }

  /** Teks offset: "TELAT +5:20" / "LEBIH CEPAT 2:00" / "TEPAT WAKTU". */
  function offsetText(sec) {
    if (sec == null) return '';
    var a = Math.abs(sec);
    if (a < 30) return 'TEPAT WAKTU';
    return (sec > 0 ? 'TELAT +' : 'LEBIH CEPAT −') + C.formatDur(a, a >= 3600);
  }

  return { compute: compute, plannedMinutes: plannedMinutes, offsetText: offsetText, hm: hm, toMin: toMin };
});
