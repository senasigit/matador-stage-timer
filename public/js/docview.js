/*!
 * Stage Timer — penampil dokumen (PDF) untuk layar panggung & thumbnail controller.
 * PDF.js baru dimuat saat dokumen pertama kali ditampilkan, jadi halaman timer tetap ringan.
 */
(function () {
  'use strict';

  var BASE = '/vendor/pdfjs/';
  var libPromise = null;
  var docCache = {};
  var docOrder = [];

  function getLib() {
    if (libPromise) return libPromise;
    var dynImport;
    try {
      // Dibungkus Function agar browser lama tidak gagal mem-parse file ini.
      dynImport = new Function('u', 'return import(u)');
    } catch (e) {
      return Promise.reject(new Error('Browser ini tidak bisa menampilkan PDF'));
    }
    libPromise = dynImport(BASE + 'pdf.min.mjs').then(function (lib) {
      lib.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.min.mjs';
      return lib;
    });
    libPromise.catch(function () { libPromise = null; });
    return libPromise;
  }

  function open(url) {
    if (docCache[url]) return docCache[url];
    var p = getLib().then(function (lib) {
      return lib.getDocument({
        url: url,
        isEvalSupported: false,
        disableRange: true,
        disableAutoFetch: true,
        standardFontDataUrl: BASE + 'standard_fonts/'
      }).promise;
    });
    docCache[url] = p;
    docOrder.push(url);
    p.catch(function () { delete docCache[url]; });
    // Simpan maksimal 3 dokumen di memori.
    while (docOrder.length > 3) {
      var old = docOrder.shift();
      var op = docCache[old];
      delete docCache[old];
      if (op) op.then(function (d) { d.destroy(); }, function () {});
    }
    return p;
  }

  /** Render halaman `pageNum` ke `canvas`, pas di kotak boxW × boxH (piksel CSS). */
  function render(url, pageNum, canvas, boxW, boxH, maxDpr) {
    return open(url).then(function (pdf) {
      var n = Math.min(Math.max(1, pageNum | 0), pdf.numPages);
      return pdf.getPage(n).then(function (page) {
        var base = page.getViewport({ scale: 1 });
        var dpr = Math.min(window.devicePixelRatio || 1, maxDpr || 2);
        var scale = Math.min(boxW / base.width, boxH / base.height);
        var vp = page.getViewport({ scale: scale * dpr });
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        canvas.style.width = Math.floor(vp.width / dpr) + 'px';
        canvas.style.height = Math.floor(vp.height / dpr) + 'px';
        return page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise.then(function () {
          return { pages: pdf.numPages, page: n };
        });
      });
    });
  }

  function pageCount(url) {
    return open(url).then(function (pdf) { return pdf.numPages; });
  }

  /** Lepaskan PDF dari memori (dipanggil saat dokumen dihapus). */
  function forget(url) {
    var p = docCache[url];
    if (!p) return;
    delete docCache[url];
    docOrder = docOrder.filter(function (u) { return u !== url; });
    p.then(function (doc) { doc.destroy(); }, function () {});
  }

  window.STDoc = { open: open, render: render, pageCount: pageCount, forget: forget };
})();
