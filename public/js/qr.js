/*!
 * QR Code generator ringkas (mode byte, koreksi error M, versi 1–10 ≈ hingga 213 karakter).
 * Mengikuti ISO/IEC 18004; dipakai untuk QR "scan untuk konek" — tanpa internet.
 */
(function (root) {
  'use strict';

  var ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26]; // codeword ECC per blok (level M)
  var BLK = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];           // jumlah blok (level M)

  function rawModules(v) {
    var r = (16 * v + 128) * v + 64;
    if (v >= 2) {
      var na = Math.floor(v / 7) + 2;
      r -= (25 * na - 10) * na - 55;
      if (v >= 7) r -= 36;
    }
    return r;
  }
  function dataCodewords(v) { return Math.floor(rawModules(v) / 8) - ECC[v] * BLK[v]; }

  function gmul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function rsDivisor(deg) {
    var r = [];
    for (var i = 0; i < deg - 1; i++) r.push(0);
    r.push(1);
    var rt = 1;
    for (i = 0; i < deg; i++) {
      for (var j = 0; j < r.length; j++) {
        r[j] = gmul(r[j], rt);
        if (j + 1 < r.length) r[j] ^= r[j + 1];
      }
      rt = gmul(rt, 2);
    }
    return r;
  }
  function rsRemainder(data, div) {
    var r = div.map(function () { return 0; });
    data.forEach(function (b) {
      var f = b ^ r.shift();
      r.push(0);
      div.forEach(function (c, i) { r[i] ^= gmul(c, f); });
    });
    return r;
  }
  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return Array.prototype.slice.call(new TextEncoder().encode(s));
    var e = unescape(encodeURIComponent(s));
    var out = [];
    for (var i = 0; i < e.length; i++) out.push(e.charCodeAt(i));
    return out;
  }

  function encode(text) {
    var bytes = utf8(String(text));
    var v;
    for (v = 1; v <= 10; v++) {
      if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(v) * 8) break;
    }
    if (v > 10) throw new Error('Teks terlalu panjang untuk QR');

    // --- bit stream ---
    var bits = [];
    function put(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    put(4, 4);
    put(bytes.length, v < 10 ? 8 : 16);
    bytes.forEach(function (b) { put(b, 8); });
    var cap = dataCodewords(v) * 8;
    put(0, Math.min(4, cap - bits.length));
    put(0, (8 - bits.length % 8) % 8);
    for (var padByte = 0xec; bits.length < cap; padByte ^= 0xec ^ 0x11) put(padByte, 8);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) {
      var b = 0;
      for (var k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
      data.push(b);
    }

    // --- ECC + interleave ---
    var nb = BLK[v];
    var el = ECC[v];
    var raw = Math.floor(rawModules(v) / 8);
    var nShort = nb - raw % nb;
    var shortLen = Math.floor(raw / nb);
    var div = rsDivisor(el);
    var blocks = [];
    for (i = 0, k = 0; i < nb; i++) {
      var dat = data.slice(k, k + shortLen - el + (i < nShort ? 0 : 1));
      k += dat.length;
      var ecc = rsRemainder(dat, div);
      if (i < nShort) dat.push(0);
      blocks.push(dat.concat(ecc));
    }
    var cw = [];
    for (i = 0; i < blocks[0].length; i++) {
      for (var j = 0; j < blocks.length; j++) {
        if (i !== shortLen - el || j >= nShort) cw.push(blocks[j][i]);
      }
    }

    // --- matriks ---
    var size = v * 4 + 17;
    var mod = [];
    var fn = [];
    for (i = 0; i < size; i++) {
      mod.push([]); fn.push([]);
      for (j = 0; j < size; j++) { mod[i].push(false); fn[i].push(false); }
    }
    function setF(x, y, d) { mod[y][x] = d; fn[y][x] = true; }

    for (i = 0; i < size; i++) { setF(6, i, i % 2 === 0); setF(i, 6, i % 2 === 0); }

    [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var d = Math.max(Math.abs(dx), Math.abs(dy));
          var xx = c[0] + dx;
          var yy = c[1] + dy;
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) setF(xx, yy, d !== 2 && d !== 4);
        }
      }
    });

    if (v > 1) {
      var na = Math.floor(v / 7) + 2;
      var stepA = Math.floor((v * 8 + na * 3 + 5) / (na * 4 - 4)) * 2;
      var pos = [6];
      for (var p = size - 7; pos.length < na; p -= stepA) pos.splice(1, 0, p);
      for (i = 0; i < na; i++) {
        for (j = 0; j < na; j++) {
          if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue;
          for (var ay = -2; ay <= 2; ay++) {
            for (var ax = -2; ax <= 2; ax++) setF(pos[i] + ax, pos[j] + ay, Math.max(Math.abs(ax), Math.abs(ay)) !== 1);
          }
        }
      }
    }

    function drawFormat(mask) {
      var d = mask; // bit level M = 00
      var r = d;
      for (var q = 0; q < 10; q++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      var fb = ((d << 10) | r) ^ 0x5412;
      function g(n) { return ((fb >>> n) & 1) === 1; }
      for (q = 0; q <= 5; q++) setF(8, q, g(q));
      setF(8, 7, g(6));
      setF(8, 8, g(7));
      setF(7, 8, g(8));
      for (q = 9; q < 15; q++) setF(14 - q, 8, g(q));
      for (q = 0; q < 8; q++) setF(size - 1 - q, 8, g(q));
      for (q = 8; q < 15; q++) setF(8, size - 15 + q, g(q));
      setF(8, size - 8, true);
    }
    drawFormat(0);

    if (v >= 7) {
      var rem = v;
      for (i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      var vb = (v << 12) | rem;
      for (i = 0; i < 18; i++) {
        var bit = ((vb >>> i) & 1) === 1;
        var a = size - 11 + i % 3;
        var bb = Math.floor(i / 3);
        setF(a, bb, bit);
        setF(bb, a, bit);
      }
    }

    // --- tempatkan data (zig-zag) ---
    var bi = 0;
    var totalBits = cw.length * 8;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (j = 0; j < 2; j++) {
          var x = right - j;
          var up = ((right + 1) & 2) === 0;
          var y = up ? size - 1 - vert : vert;
          if (!fn[y][x] && bi < totalBits) {
            mod[y][x] = ((cw[bi >>> 3] >>> (7 - (bi & 7))) & 1) === 1;
            bi++;
          }
        }
      }
    }

    // --- mask terbaik ---
    function applyMask(m) {
      for (var yy = 0; yy < size; yy++) {
        for (var xx = 0; xx < size; xx++) {
          var inv;
          switch (m) {
            case 0: inv = (xx + yy) % 2 === 0; break;
            case 1: inv = yy % 2 === 0; break;
            case 2: inv = xx % 3 === 0; break;
            case 3: inv = (xx + yy) % 3 === 0; break;
            case 4: inv = (Math.floor(xx / 3) + Math.floor(yy / 2)) % 2 === 0; break;
            case 5: inv = (xx * yy) % 2 + (xx * yy) % 3 === 0; break;
            case 6: inv = ((xx * yy) % 2 + (xx * yy) % 3) % 2 === 0; break;
            default: inv = ((xx + yy) % 2 + (xx * yy) % 3) % 2 === 0;
          }
          if (inv && !fn[yy][xx]) mod[yy][xx] = !mod[yy][xx];
        }
      }
    }
    var P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    var P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    function finderLike(get) {
      var a = true;
      var c = true;
      for (var q = 0; q < 11; q++) {
        var val = get(q) ? 1 : 0;
        if (val !== P1[q]) a = false;
        if (val !== P2[q]) c = false;
        if (!a && !c) return false;
      }
      return true;
    }
    function penalty() {
      var s = 0;
      var dark = 0;
      var xx, yy, run, c;
      for (yy = 0; yy < size; yy++) {
        run = 0; c = null;
        for (xx = 0; xx < size; xx++) {
          if (mod[yy][xx] === c) { run++; if (run === 5) s += 3; else if (run > 5) s++; } else { c = mod[yy][xx]; run = 1; }
          if (mod[yy][xx]) dark++;
        }
      }
      for (xx = 0; xx < size; xx++) {
        run = 0; c = null;
        for (yy = 0; yy < size; yy++) {
          if (mod[yy][xx] === c) { run++; if (run === 5) s += 3; else if (run > 5) s++; } else { c = mod[yy][xx]; run = 1; }
        }
      }
      for (yy = 0; yy < size - 1; yy++) {
        for (xx = 0; xx < size - 1; xx++) {
          c = mod[yy][xx];
          if (c === mod[yy][xx + 1] && c === mod[yy + 1][xx] && c === mod[yy + 1][xx + 1]) s += 3;
        }
      }
      for (yy = 0; yy < size; yy++) {
        for (xx = 0; xx <= size - 11; xx++) {
          if (finderLike(function (q) { return mod[yy][xx + q]; })) s += 40;
        }
      }
      for (xx = 0; xx < size; xx++) {
        for (yy = 0; yy <= size - 11; yy++) {
          if (finderLike(function (q) { return mod[yy + q][xx]; })) s += 40;
        }
      }
      var tot = size * size;
      s += (Math.ceil(Math.abs(dark * 20 - tot * 10) / tot) - 1) * 10;
      return s;
    }

    var best = 0;
    var bestScore = Infinity;
    for (var m = 0; m < 8; m++) {
      applyMask(m);
      drawFormat(m);
      var sc = penalty();
      if (sc < bestScore) { bestScore = sc; best = m; }
      applyMask(m);
    }
    applyMask(best);
    drawFormat(best);
    return { size: size, modules: mod, version: v, mask: best };
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }

  function svg(text) {
    var q = encode(text);
    var n = q.size;
    var b = 4;
    var d = '';
    for (var y = 0; y < n; y++) {
      for (var x = 0; x < n; x++) if (q.modules[y][x]) d += 'M' + (x + b) + ' ' + (y + b) + 'h1v1h-1z';
    }
    var w = n + 2 * b;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + w + '" shape-rendering="crispEdges" role="img" aria-label="QR: ' + esc(text) + '">' +
      '<rect width="' + w + '" height="' + w + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }

  root.QR = { encode: encode, svg: svg };
})(typeof window !== 'undefined' ? window : this);
