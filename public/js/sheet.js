/*!
 * Stage Timer — baca & tulis spreadsheet tanpa library luar.
 *   STSheet.read(file)          → Promise<{ sheets: [{ name, rows: [[teks]] }] }>   (.xlsx / .csv / .tsv / .txt)
 *   STSheet.parseText(teks)     → rows (CSV / TSV / hasil copy-paste dari Excel & Google Sheets)
 *   STSheet.xlsx(sheets)        → Blob .xlsx   (sheets: [{ name, rows, widths?, bold? }])
 *   STSheet.download(blob, nama)
 */
(function (root) {
  'use strict';

  // ───────── Teks: CSV / TSV / paste ─────────
  function parseText(text) {
    text = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    var first = text.split('\n').slice(0, 5).join('\n');
    var count = function (ch) { return first.split(ch).length - 1; };
    var sep = count('\t') ? '\t' : count(';') > count(',') ? ';' : ',';
    var rows = [], row = [], cell = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"' && cell === '') q = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.map(function (r) { return r.map(function (x) { return x.trim(); }); });
  }

  // ───────── ZIP (xlsx = zip berisi XML) ─────────
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
  function unzip(buf) {
    var b = new Uint8Array(buf), files = {};
    var e = -1;
    for (var i = b.length - 22; i >= Math.max(0, b.length - 65558); i--) if (u32(b, i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('Bukan file Office (.xlsx / .docx) yang valid');
    var n = u16(b, e + 10), off = u32(b, e + 16);
    for (var k = 0; k < n; k++) {
      if (u32(b, off) !== 0x02014b50) break;
      var method = u16(b, off + 10), csize = u32(b, off + 20);
      var nl = u16(b, off + 28), xl = u16(b, off + 30), cl = u16(b, off + 32), lo = u32(b, off + 42);
      var name = new TextDecoder().decode(b.subarray(off + 46, off + 46 + nl));
      var start = lo + 30 + u16(b, lo + 26) + u16(b, lo + 28);
      files[name] = { method: method, data: b.subarray(start, start + csize) };
      off += 46 + nl + xl + cl;
    }
    return files;
  }
  function inflate(f) {
    if (f.method === 0) return Promise.resolve(new TextDecoder().decode(f.data));
    if (f.method !== 8) return Promise.reject(new Error('Kompresi xlsx tidak didukung'));
    if (typeof DecompressionStream === 'undefined') {
      return Promise.reject(new Error('Browser ini belum bisa membaca .xlsx — simpan sebagai CSV, atau copy-paste dari Excel'));
    }
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([f.data]).stream().pipeThrough(ds);
    return new Response(stream).text();
  }
  function xml(t) { return new DOMParser().parseFromString(t, 'application/xml'); }
  function kids(el, tag) {
    var out = [];
    if (!el) return out;
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === tag) out.push(c);
    return out;
  }
  function all(doc, tag) { return Array.prototype.slice.call(doc.getElementsByTagNameNS('*', tag)); }
  function colIndex(ref) {
    var m = /^([A-Z]+)/.exec(ref || ''), n = 0;
    if (!m) return -1;
    for (var i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }
  var TIME_IDS = [18, 19, 20, 21, 22, 45, 46, 47];
  var DATE_IDS = [14, 15, 16, 17];
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function timeText(v, longHours) {
    var s = Math.round(v * 86400);
    if (!longHours) s = ((s % 86400) + 86400) % 86400;
    return Math.floor(s / 3600) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60);
  }

  function readXlsx(buf) {
    var files = unzip(buf);
    var get = function (p) { return files[p] ? inflate(files[p]) : Promise.resolve(''); };
    return Promise.all([get('xl/workbook.xml'), get('xl/_rels/workbook.xml.rels'), get('xl/sharedStrings.xml'), get('xl/styles.xml')]).then(function (r) {
      if (!r[0]) throw new Error('Bukan file Office (.xlsx / .docx) yang valid');
      var wb = xml(r[0]), rels = {}, shared = [], fmts = [], custom = {};
      if (r[1]) all(xml(r[1]), 'Relationship').forEach(function (x) { rels[x.getAttribute('Id')] = x.getAttribute('Target'); });
      if (r[2]) all(xml(r[2]), 'si').forEach(function (si) {
        shared.push(all(si, 't').map(function (t) { return t.textContent; }).join(''));
      });
      if (r[3]) {
        var st = xml(r[3]);
        all(st, 'numFmt').forEach(function (n) { custom[n.getAttribute('numFmtId')] = n.getAttribute('formatCode') || ''; });
        var xfs = all(st, 'cellXfs')[0];
        kids(xfs, 'xf').forEach(function (x) { fmts.push(+x.getAttribute('numFmtId') || 0); });
      }
      function kind(s) {
        var id = fmts[s] || 0;
        if (TIME_IDS.indexOf(id) >= 0) return id === 46 ? 'dur' : 'time';
        if (DATE_IDS.indexOf(id) >= 0) return 'date';
        var code = custom[id];
        if (!code) return '';
        code = code.replace(/"[^"]*"/g, '').replace(/\\./g, '');
        if (/\[h+\]/i.test(code)) return 'dur';
        if (/[hs]/i.test(code.replace(/\[[^\]]*\]/g, ''))) return 'time';
        if (/[dy]/i.test(code)) return 'date';
        return '';
      }
      var list = all(wb, 'sheet').map(function (s) {
        var rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
        var t = String(rels[rid] || '').replace(/^\/?(xl\/)?/, '');
        return { name: s.getAttribute('name') || 'Sheet', path: 'xl/' + t, hidden: /hidden/i.test(s.getAttribute('state') || '') };
      }).filter(function (s) { return !s.hidden && files[s.path]; });
      return Promise.all(list.map(function (s) { return get(s.path); })).then(function (texts) {
        return {
          sheets: list.map(function (s, i) {
            var doc = xml(texts[i]), rows = [];
            all(doc, 'row').forEach(function (row) {
              var ri = (+row.getAttribute('r') || rows.length + 1) - 1;
              var out = rows[ri] = rows[ri] || [];
              kids(row, 'c').forEach(function (c) {
                var ci = colIndex(c.getAttribute('r'));
                if (ci < 0) ci = out.length;
                var t = c.getAttribute('t') || 'n', v = kids(c, 'v')[0], val = '';
                if (t === 's') val = shared[+(v && v.textContent)] || '';
                else if (t === 'inlineStr') val = all(c, 't').map(function (x) { return x.textContent; }).join('');
                else if (t === 'b') val = v && v.textContent === '1' ? 'TRUE' : 'FALSE';
                else if (v) {
                  val = v.textContent;
                  if (t === 'n' && val !== '' && isFinite(+val)) {
                    var k = kind(+c.getAttribute('s') || 0);
                    if (k === 'time' || k === 'dur') val = timeText(+val, k === 'dur' || +val >= 1 && k !== 'time');
                    else if (k === 'date') { var d = new Date(Math.round((+val - 25569) * 86400000)); val = d.toISOString().slice(0, 10); }
                    else if (/\.\d{6,}/.test(val)) val = String(Math.round(+val * 1e6) / 1e6);
                  }
                }
                out[ci] = String(val).trim();
              });
            });
            for (var k = 0; k < rows.length; k++) {
              rows[k] = rows[k] || [];
              for (var j = 0; j < rows[k].length; j++) if (rows[k][j] === undefined) rows[k][j] = '';
            }
            return { name: s.name, rows: rows };
          })
        };
      });
    });
  }

  function read(file) {
    var name = String(file.name || '').toLowerCase();
    if (/\.xlsx$/.test(name)) return file.arrayBuffer().then(readXlsx);
    if (/\.xls$/.test(name)) return Promise.reject(new Error('Format .xls lama belum didukung — simpan ulang sebagai .xlsx atau CSV'));
    return file.text().then(function (t) { return { sheets: [{ name: file.name || 'Data', rows: parseText(t) }] }; });
  }

  // ───────── Tulis .xlsx (zip tanpa kompresi) ─────────
  var CRC = (function () {
    var t = [];
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(b) { var c = 0xFFFFFFFF; for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zip(entries, type) {
    var enc = new TextEncoder(), parts = [], central = [], off = 0;
    function h16(v) { return [v & 255, (v >>> 8) & 255]; }
    function h32(v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; }
    entries.forEach(function (e) {
      var name = enc.encode(e.name), data = enc.encode(e.text), crc = crc32(data);
      var common = [].concat(h16(20), h16(0x0800), h16(0), h16(0), h16(0x21), h32(crc), h32(data.length), h32(data.length), h16(name.length), h16(0));
      var local = new Uint8Array([].concat(h32(0x04034b50), common));
      parts.push(local, name, data);
      central.push(new Uint8Array([].concat(h32(0x02014b50), h16(20), common, h16(0), h16(0), h16(0), h32(0), h32(off))), name);
      off += local.length + name.length + data.length;
    });
    var csize = central.reduce(function (a, x) { return a + x.length; }, 0);
    var end = new Uint8Array([].concat(h32(0x06054b50), h16(0), h16(0), h16(entries.length), h16(entries.length), h32(csize), h32(off), h16(0)));
    return new Blob(parts.concat(central, [end]), { type: type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  function x(s) {
    return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }
  function colName(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
  function sheetXml(sh) {
    var cols = (sh.widths || []).map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('');
    var rows = sh.rows.map(function (r, ri) {
      var bold = sh.bold && sh.bold.indexOf(ri) >= 0;
      return '<row r="' + (ri + 1) + '">' + r.map(function (v, ci) {
        var ref = colName(ci) + (ri + 1), st = bold ? ' s="1"' : ' s="2"';
        if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"' + st + '><v>' + v + '</v></c>';
        if (v === '' || v == null) return '';
        return '<c r="' + ref + '"' + st + ' t="inlineStr"><is><t xml:space="preserve">' + x(v) + '</t></is></c>';
      }).join('') + '</row>';
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      (sh.freeze ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="' + sh.freeze + '" topLeftCell="A' + (sh.freeze + 1) + '" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '') +
      (cols ? '<cols>' + cols + '</cols>' : '') + '<sheetData>' + rows + '</sheetData></worksheet>';
  }
  function xlsx(sheets) {
    var NS = 'http://schemas.openxmlformats.org/';
    var e = [
      { name: '[Content_Types].xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="' + NS + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>' },
      { name: '_rels/.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="' + NS + 'package/2006/relationships"><Relationship Id="rId1" Type="' + NS + 'officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="' + NS + 'spreadsheetml/2006/main" xmlns:r="' + NS + 'officeDocument/2006/relationships"><sheets>' +
        sheets.map(function (s, i) { return '<sheet name="' + x(String(s.name || 'Sheet' + (i + 1)).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="' + NS + 'package/2006/relationships">' +
        sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="' + NS + 'officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
        '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + NS + 'officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="' + NS + 'spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"><alignment vertical="top" wrapText="1"/></xf><xf applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>' }
    ];
    sheets.forEach(function (s, i) { e.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', text: sheetXml(s) }); });
    return zip(e);
  }

  function download(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  /** Isi teks satu file di dalam zip (.docx/.xlsx), atau '' bila tidak ada. */
  function zipText(buf, name) { var f = unzip(buf)[name]; return f ? inflate(f) : Promise.resolve(''); }

  root.STSheet = { read: read, readXlsx: readXlsx, parseText: parseText, xlsx: xlsx, zip: zip, zipText: zipText, download: download };
})(typeof self !== 'undefined' ? self : this);
