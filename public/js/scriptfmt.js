/*!
 * Matador Show — format naskah Script MC (dipakai editor, tampilan MC, ekspor & test).
 * Gaya naskah: ucapan MC HURUF KAPITAL, "/" jeda pendek, "//" jeda panjang, cue teknis ">> … <<" (merah, tengah),
 * aba-aba ">>>MC ON STAGE", "MC VO" = dari belakang panggung, catatan dalam kurung "(NOTE : …)".
 * Judul segmen: "3. MENYANYIKAN LAGU INDONESIA RAYA - (08.20-08.30 - DUR: 10')".
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.STScript = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KINDS = { mc: 'Ucapan MC', cue: 'Cue >> <<', aba: 'Aba-aba >>>', note: 'Catatan ( )' };
  var WHO_DEFAULT = ['MC 1', 'MC 2', 'MC 1 & 2', 'MC VO'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function up(s) { return String(s == null ? '' : s).toUpperCase(); }
  function pad(n) { return n < 10 ? '0' + n : String(n); }

  // ───────── Judul segmen ─────────
  function dot(hm) { return String(hm || '').replace(':', '.'); }
  function durText(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    if (sec % 60 && sec < 600) return sec >= 60 ? Math.floor(sec / 60) + "'" + pad(sec % 60) + '"' : sec + '"';
    return Math.round(sec / 60) + "'";
  }
  /** "3. JUDUL - (08.20-08.30 - DUR: 10')" — t = timer, no = nomor, pl = {start, end} "HH:MM" (opsional) */
  function heading(t, no, pl) {
    var parts = [];
    if (pl && pl.start) parts.push(dot(pl.start) + (pl.end ? '-' + dot(pl.end) : ''));
    if (t.mode === 'tod') { if (t.target) parts.push('S/D ' + dot(t.target)); }
    else if (t.duration) parts.push('DUR: ' + durText(t.duration));
    return no + '. ' + up(t.title) + (parts.length ? ' - (' + parts.join(' - ') + ')' : '');
  }

  // ───────── Tampilan HTML (editor pratinjau, layar MC, cetak) ─────────
  /** Teks satu baris: jeda "/" "//", catatan "( … )" dan cue ">> … <<" di tengah kalimat diberi gaya. */
  function inline(text) {
    var out = '', re = /(\([^()\n]*\)|>>[^<\n]*<<|\/\/|\/)/g, last = 0, m;
    text = up(text);
    while ((m = re.exec(text))) {
      out += esc(text.slice(last, m.index));
      var tok = m[0];
      if (tok === '//') out += '<span class="p2">//</span>';
      else if (tok === '/') out += '<span class="p1">/</span>';
      else if (tok[0] === '(') out += '<span class="nt">' + esc(tok) + '</span>';
      else out += '<span class="cu">' + esc(tok) + '</span>';
      last = re.lastIndex;
    }
    return (out + esc(text.slice(last))).replace(/\n/g, '<br>');
  }
  function lineHtml(l) {
    var t = String(l.text || '');
    if (l.k === 'cue') return '<div class="sl sl-cue">&gt;&gt; ' + esc(up(t.trim())) + ' &lt;&lt;</div>';
    if (l.k === 'aba') return '<div class="sl sl-aba">&gt;&gt;&gt;' + esc(up(t.trim())) + '</div>';
    if (l.k === 'note') return '<div class="sl sl-note">(' + esc(up(t.trim().replace(/^\(|\)$/g, ''))) + ')</div>';
    return '<div class="sl sl-mc">' + (l.who ? '<b class="who">' + esc(up(l.who)) + '</b>' : '') + '<div class="tx">' + inline(t) + '</div></div>';
  }
  function scriptHtml(lines) { return (lines || []).map(lineHtml).join(''); }

  // ───────── Teks biasa (salin ke WhatsApp / Claude, juga bisa ditempel balik) ─────────
  function lineText(l) {
    var t = String(l.text || '').trim();
    if (l.k === 'cue') return '>> ' + up(t) + ' <<';
    if (l.k === 'aba') return '>>>' + up(t);
    if (l.k === 'note') return '(' + up(t.replace(/^\(|\)$/g, '')) + ')';
    return (l.who ? up(l.who) + ' : ' : '') + up(t);
  }
  /** segs: [{ head, lines }] */
  function toText(meta, segs) {
    var head = [];
    if (meta && meta.name) head.push('"' + up(meta.name) + '"');
    if (meta && (meta.venue || meta.date)) head.push(up([meta.venue, meta.date].filter(Boolean).join(', ')));
    return (head.length ? head.join('\n') + '\n\n' : '') + segs.map(function (s) {
      return s.head + '\n' + (s.lines || []).map(lineText).join('\n');
    }).join('\n\n') + '\n';
  }

  // ───────── Baca naskah (tempel dari Word / teks / .docx) ─────────
  var H_RX = /^\s*(\d{1,3})\s*[.)]\s*(\S.*)$/;
  var TIME_RX = /(\d{1,2})[.:](\d{2})\s*[-–—~]\s*(\d{1,2})[.:](\d{2})/;
  var DUR_RX = /DUR(?:ASI)?\s*[:.=]?\s*(\d+)\s*(?:['’′]|MENIT|MNT|M\b)?/i;
  var WHO_RX = /^((?:MC|HOST|PEMBAWA ACARA|VO)\b[^:\t]{0,18}?)\s*(?::|\t)\s*(.*)$/i;
  var WHO_ALONE = /^(?:MC|HOST)\b[\w .&+,]{0,16}$/i;

  function hm(h, m) { return +h < 24 && +m < 60 ? pad(+h) + ':' + m : ''; }
  function classify(text) {
    var m;
    text = text.trim();
    if ((m = /^>{3}\s*(.*)$/.exec(text))) return { k: 'aba', text: m[1].trim() };
    if ((m = /^>{2}\s*(.*?)\s*<*\s*$/.exec(text))) return { k: 'cue', text: m[1].trim() };
    if ((m = /^\((.*)\)\s*$/.exec(text))) return { k: 'note', text: m[1].trim() };
    return { k: 'mc', text: text };
  }
  /** Baris-baris naskah satu segmen. Ucapan berurutan dari MC yang sama digabung jadi satu blok. */
  function parseLines(text) {
    var out = [], who = '', gap = false;
    String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach(function (raw) {
      var line = raw.replace(/\u00a0/g, ' ').replace(/\s+$/, '');
      if (!line.trim()) { gap = true; return; }
      var m = WHO_RX.exec(line.trim()), c;
      if (m) { who = up(m[1].trim()); if (!m[2].trim()) { gap = false; return; } c = classify(m[2]); }
      else if (WHO_ALONE.test(line.trim()) && line.trim() === up(line.trim())) { who = up(line.trim()); gap = false; return; }
      else c = classify(line);
      var prev = out[out.length - 1];
      if (c.k === 'mc' && prev && prev.k === 'mc' && prev.who === who && !m) prev.text += (gap ? '\n\n' : '\n') + c.text;
      else out.push({ k: c.k, who: c.k === 'mc' ? who : '', text: c.text });
      gap = false;
    });
    return out;
  }
  /**
   * Naskah lengkap → { pre: baris sebelum segmen pertama, sections: [{ no, title, start, end, dur, lines }] }.
   * Judul segmen = baris bernomor yang memuat jam / DUR. Bila tidak ada satu pun yang memuat jam,
   * dipakai baris bernomor yang urut (1, 2, 3, …) dan bukan bagian dari daftar bernomor (mis. daftar VIP).
   */
  function parseDoc(text) {
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    var cand = lines.map(function (l) { var m = H_RX.exec(l.replace(/\u00a0/g, ' ')); return m ? { no: +m[1], rest: m[2].trim() } : null; });
    var timed = cand.some(function (c) { return c && (TIME_RX.test(c.rest) || DUR_RX.test(c.rest)); });
    var sections = [], cur = null, buf = [], pre = [], lastNo = 0;
    function flush() { var ls = parseLines(buf.join('\n')); if (cur) cur.lines = ls; else pre = ls; buf = []; }
    lines.forEach(function (l, i) {
      var c = cand[i], isHead = false;
      if (c) {
        if (timed) isHead = TIME_RX.test(c.rest) || DUR_RX.test(c.rest);
        else isHead = c.no === lastNo + 1 && !(i > 0 && cand[i - 1]) && c.rest.length <= 120;
      }
      if (!isHead) { buf.push(l); return; }
      flush();
      var tm = TIME_RX.exec(c.rest), dm = DUR_RX.exec(c.rest);
      var title = c.rest.replace(/\s*[-–—]?\s*\(?\s*\d{1,2}[.:]\d{2}\s*[-–—~].*$/, '').replace(/\s*[-–—]?\s*\(?\s*DUR(?:ASI)?\b.*$/i, '').replace(/[\s\-–—:]+$/, '').trim();
      cur = { no: c.no, title: title || c.rest, start: tm ? hm(tm[1], tm[2]) : '', end: tm ? hm(tm[3], tm[4]) : '', dur: dm ? +dm[1] * 60 : 0, lines: [] };
      sections.push(cur);
      lastNo = c.no;
    });
    flush();
    return { pre: pre, sections: sections };
  }
  /** Kunci pencocokan judul segmen naskah ↔ rundown. */
  function key(s) { return up(s).replace(/[^A-Z0-9]+/g, ' ').trim(); }

  // ───────── Word (.docx): A5 landscape, Times New Roman 12, rata kiri-kanan ─────────
  function x(s) {
    return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }
  function run(text, o) {
    o = o || {};
    var pr = (o.b ? '<w:b/>' : '') + (o.i ? '<w:i/>' : '') + (o.color ? '<w:color w:val="' + o.color + '"/>' : '');
    return String(text).split('\n').map(function (part, i) {
      return (i ? '<w:r><w:br/></w:r>' : '') + '<w:r>' + (pr ? '<w:rPr>' + pr + '</w:rPr>' : '') + '<w:t xml:space="preserve">' + x(part) + '</w:t></w:r>';
    }).join('');
  }
  function para(runs, o) {
    o = o || {};
    var pr = (o.pageBreak ? '<w:pageBreakBefore/>' : '') + (o.keepNext ? '<w:keepNext/>' : '') +
      (o.space ? '<w:spacing w:before="' + o.space + '"/>' : '') + '<w:jc w:val="' + (o.jc || 'both') + '"/>';
    return '<w:p><w:pPr>' + pr + '</w:pPr>' + runs + '</w:p>';
  }
  function lineXml(l) {
    var t = String(l.text || '').trim();
    if (l.k === 'cue') return para(run('>> ' + up(t) + ' <<', { b: true, color: 'FF0000' }), { jc: 'center' });
    if (l.k === 'aba') return para(run('>>>' + up(t), { b: true }), { jc: 'left' });
    if (l.k === 'note') return para(run('(' + up(t.replace(/^\(|\)$/g, '')) + ')', { i: true }), { jc: 'left' });
    return para((l.who ? run(up(l.who) + ' :', { b: true }) + '<w:r><w:tab/></w:r>' : '') + run(up(t)), { jc: 'both' });
  }
  /** Isi file .docx sebagai daftar {name, text} (dibungkus zip oleh STSheet.zip). */
  function docxEntries(meta, segs, opts) {
    opts = opts || {};
    var W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    var PK = 'http://schemas.openxmlformats.org/package/2006/';
    var body = segs.map(function (s, i) {
      return para(run(s.head, { b: true }), { pageBreak: opts.pagePerSeg && i > 0, keepNext: true, space: i && !opts.pagePerSeg ? 240 : 0, jc: 'left' }) +
        (s.lines || []).map(lineXml).join('');
    }).join('') || para(run('(Naskah masih kosong)', { i: true }));
    var hdr = [meta.name ? '"' + up(meta.name) + '"' : '', up([meta.venue, meta.date].filter(Boolean).join(', '))].filter(Boolean);
    return [
      { name: '[Content_Types].xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="' + PK + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>' },
      { name: '_rels/.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="' + PK + 'relationships"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="word/document.xml"/></Relationships>' },
      { name: 'word/_rels/document.xml.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="' + PK + 'relationships"><Relationship Id="rId1" Type="' + R + '/styles" Target="styles.xml"/><Relationship Id="rId2" Type="' + R + '/header" Target="header1.xml"/></Relationships>' },
      { name: 'word/styles.xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="' + W + '"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:eastAsia="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="id-ID"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>' },
      { name: 'word/header1.xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="' + W + '">' +
        (hdr.length ? hdr.map(function (h, i) { return para(run(h, { b: i === 0 }), { jc: 'center' }); }).join('') : para('')) + '</w:hdr>' },
      { name: 'word/document.xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="' + W + '" xmlns:r="' + R + '"><w:body>' + body +
        '<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="8391" w:orient="landscape"/><w:pgMar w:top="1134" w:right="851" w:bottom="851" w:left="851" w:header="425" w:footer="425" w:gutter="0"/></w:sectPr></w:body></w:document>' }
    ];
  }
  /** Teks paragraf dari word/document.xml (untuk impor .docx). Sel tabel dipisah tab, mis. "MC 1<tab>TEKS". */
  function docxText(xmlText) {
    return String(xmlText)
      .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g, function (m, cell) { return cell.replace(/<\/w:p>/g, '\n').replace(/\n+$/, '') + '\t'; })
      .replace(/<\/w:tr>/g, '\n').replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
      .replace(/\t\n/g, '\n').replace(/\n\t+/g, '\n').replace(/\n{3,}/g, '\n\n');
  }

  return {
    KINDS: KINDS, WHO_DEFAULT: WHO_DEFAULT, esc: esc, up: up, heading: heading, durText: durText,
    inline: inline, lineHtml: lineHtml, scriptHtml: scriptHtml, lineText: lineText, toText: toText,
    parseLines: parseLines, parseDoc: parseDoc, key: key, docxEntries: docxEntries, docxText: docxText
  };
});
