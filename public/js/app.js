/*!
 * Stage Timer — koneksi browser.
 *
 * Dua mode, dipilih otomatis:
 *  - LOKAL  : dibuka dari server di laptop FOH (node server.js). State lewat Server-Sent Events,
 *             perintah lewat HTTP, jam disamakan ke jam server.
 *  - ONLINE : dibuka dari Firebase Hosting. State tersimpan di Firebase Realtime Database dalam
 *             sebuah "ruang". Link layar hanya bisa melihat; link controller/HP memuat kunci kontrol.
 */
(function () {
  'use strict';

  var FB_VERSION = '13.5.1';
  var E = window.STEngine;
  var ST = window.ST = { state: null, offset: 0, connected: false, from: 'FOH', mode: null, room: { id: '', key: '' } };
  var listeners = [];
  var statusListeners = [];
  var synced = false;

  ST.now = function () { return Date.now() + ST.offset; };
  ST.tz = function () { return window.STCore.effectiveTz(ST.state || {}); };

  ST.on = function (fn) { listeners.push(fn); if (ST.state) fn(ST.state); };
  ST.onStatus = function (fn) { statusListeners.push(fn); fn(ST.connected); };

  function setConnected(c) {
    if (c === ST.connected) return;
    ST.connected = c;
    for (var i = 0; i < statusListeners.length; i++) statusListeners[i](c);
  }
  function emit(s) {
    ST.state = s;
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](s); } catch (err) { if (window.console) console.error(err); }
    }
  }
  function ls(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) { /* abaikan */ } }
  function localTz() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } }
  function clean(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }

  // ═════════════════════════ Deteksi mode ═════════════════════════
  // Firebase Hosting menyediakan /__/firebase/init.json; server lokal tidak.
  var db = null;
  ST.ready = fetch('/__/firebase/init.json', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; })
    .then(function (cfg) {
      if (!cfg || !cfg.projectId) { ST.mode = 'local'; return 'local'; }
      ST.mode = 'cloud';
      readRoom();
      return cloudInit(cfg).then(function () { return 'cloud'; }, function (e) {
        ST.cloudError = e.message;
        ST.toast('Gagal memuat Firebase — cek koneksi internet', 'err');
        return 'cloud';
      });
    });

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = function () { reject(new Error('Gagal memuat ' + src)); };
      document.head.appendChild(s);
    });
  }
  function cloudInit(cfg) {
    var base = '/__/firebase/' + FB_VERSION + '/';
    return loadScript(base + 'firebase-app-compat.js')
      .then(function () { return loadScript(base + 'firebase-database-compat.js'); })
      .then(function () {
        if (!cfg.databaseURL) cfg.databaseURL = 'https://' + cfg.projectId + '-default-rtdb.asia-southeast1.firebasedatabase.app';
        ST.databaseURL = cfg.databaseURL;
        var app = window.firebase.apps.length ? window.firebase.app() : window.firebase.initializeApp(cfg);
        db = app.database();
        if ('serviceWorker' in navigator && location.protocol === 'https:') {
          navigator.serviceWorker.register('/sw.js').catch(function () { /* abaikan */ });
        }
      });
  }

  // ═════════════════════════ Ruang (mode online) ═════════════════════════
  var RX_ROOM = /^[a-z0-9]{8,32}$/;
  var RX_KEY = /^[a-z0-9]{16,64}$/;
  function parseQs(s) {
    var o = {};
    String(s || '').replace(/^[#?]/, '').split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('=');
      try { o[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1)); } catch (e) { /* abaikan */ }
    });
    return o;
  }
  function readRoom() {
    var h = parseQs(location.hash), q = parseQs(location.search);
    var r = String(h.r || q.r || '').toLowerCase();
    var k = String(h.k || q.k || '').toLowerCase();
    var sr = ls('st_room'), sk = ls('st_key');
    if (!RX_ROOM.test(r)) { r = ''; k = ''; }
    if (!r) { r = RX_ROOM.test(sr) ? sr : ''; k = r ? sk : ''; }
    else if (!k && r === sr) k = sk;
    ST.room = { id: r, key: RX_KEY.test(k) ? k : '' };
    ST.viewOnly = !ST.room.key;
  }
  /** Simpan ruang di perangkat ini (controller/HP), supaya halaman bisa dibuka ulang tanpa link. */
  ST.rememberRoom = function () {
    if (ST.room.id && ST.room.key) { lsSet('st_room', ST.room.id); lsSet('st_key', ST.room.key); }
  };
  ST.forgetRoom = function () { lsSet('st_room', ''); lsSet('st_key', ''); };

  /** Link ke halaman lain. withKey = sertakan kunci kontrol (controller & HP). */
  ST.link = function (page, withKey, query) {
    if (ST.mode !== 'cloud') return page + (query || '');
    var h = '#r=' + ST.room.id + (withKey && ST.room.key ? '&k=' + ST.room.key : '');
    return location.origin + page + (query || '') + h;
  };
  function keepRoomInUrl(withKey) {
    if (parseQs(location.hash).r || !ST.room.id || !window.history || !history.replaceState) return;
    var h = '#r=' + ST.room.id + (withKey && ST.room.key ? '&k=' + ST.room.key : '');
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch (e) { /* abaikan */ }
  }

  var ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789';
  function randomId(n) {
    var a = new Uint8Array(n), s = '';
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < n; i++) s += ALPHA.charAt(a[i] % ALPHA.length);
    return s;
  }
  function proof() {
    return { k: ST.room.key, t: window.firebase.database.ServerValue.TIMESTAMP };
  }

  /** Buat ruang show baru (mode online). */
  ST.createRoom = function () {
    return ST.ready.then(function () {
      if (!db) throw new Error(ST.cloudError || 'Firebase belum siap');
      var id = randomId(12), key = randomId(24);
      var S = E.defaultState();
      S.display.timezone = localTz(); // jam mengikuti lokasi pembuat ruang (bisa diubah di Pengaturan)
      var upd = {};
      upd['keys/' + id] = key;
      upd['proof/' + id] = { k: key, t: window.firebase.database.ServerValue.TIMESTAMP };
      upd['rooms/' + id + '/s'] = clean(S);
      return db.ref().update(upd).then(function () {
        ST.room = { id: id, key: key };
        ST.viewOnly = false;
        ST.rememberRoom();
        return ST.room;
      });
    });
  };

  /** Cek ruang masih ada. Hasil: pengaturan layar ruang, atau null. */
  ST.peekRoom = function () {
    return ST.ready.then(function () {
      if (!db || !ST.room.id) return null;
      return db.ref('rooms/' + ST.room.id + '/s/display').once('value').then(function (s) { return s.val(); }, function () { return null; });
    });
  };

  /** Pesan penuh layar (mis. layar dibuka tanpa link ruang). */
  ST.block = function (title, text) {
    function show() {
      var el = document.getElementById('st-block');
      if (!el) {
        el = document.createElement('div');
        el.id = 'st-block';
        el.setAttribute('style', 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:32px;background:#0b0d11;color:#e8ecf3;font-family:Arial,Helvetica,sans-serif;text-align:center');
        document.body.appendChild(el);
      }
      el.innerHTML = '';
      var h = document.createElement('div');
      h.setAttribute('style', 'font-size:28px;font-weight:bold');
      h.textContent = title;
      var p = document.createElement('div');
      p.setAttribute('style', 'font-size:17px;color:#9aa4b5;max-width:640px;line-height:1.5');
      p.textContent = text;
      var a = document.createElement('a');
      a.href = '/';
      a.textContent = 'Ke halaman awal';
      a.setAttribute('style', 'color:#8db8ff;font-size:16px');
      el.appendChild(h); el.appendChild(p); el.appendChild(a);
    }
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
  };

  // ═════════════════════════ Koneksi ═════════════════════════
  ST.connect = function (role) {
    ST.role = role || 'other';
    ST.ready.then(function (mode) {
      if (mode === 'cloud') connectCloud(ST.role);
      else connectLocal(ST.role);
    });
  };

  // ---------- Lokal: sinkron jam gaya NTP (ambil sampel dengan jeda pulang-pergi terkecil) ----------
  function syncTime() {
    var results = [];
    var n = 0;
    function one() {
      var t0 = Date.now();
      fetch('/api/time?_=' + t0, { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          var t1 = Date.now();
          results.push({ rtt: t1 - t0, off: j.now - (t0 + t1) / 2 });
        })
        .catch(function () { /* coba lagi nanti */ })
        .then(function () { if (++n < 4) setTimeout(one, 120); else done(); });
    }
    function done() {
      if (!results.length) return;
      results.sort(function (a, b) { return a.rtt - b.rtt; });
      ST.offset = Math.round(results[0].off);
      synced = true;
    }
    one();
  }

  function connectLocal(role) {
    var es = null;
    var lastSeen = Date.now();

    function open() {
      if (es) { try { es.close(); } catch (e) { /* abaikan */ } }
      es = new EventSource('/events?role=' + encodeURIComponent(role));
      es.onopen = function () { lastSeen = Date.now(); setConnected(true); syncTime(); };
      es.onmessage = function (e) {
        lastSeen = Date.now();
        var s;
        try { s = JSON.parse(e.data); } catch (err) { return; }
        if (!synced && s.serverNow) ST.offset = s.serverNow - Date.now();
        setConnected(true);
        emit(s);
        scheduleSweep();
      };
      es.addEventListener('ping', function () { lastSeen = Date.now(); });
      es.onerror = function () { setConnected(false); };
    }

    open();
    setInterval(syncTime, 30000);
    // Penjaga koneksi: Wi-Fi venue kadang memutus diam-diam.
    setInterval(function () {
      if (!es || es.readyState === 2 || Date.now() - lastSeen > 25000) { setConnected(false); open(); }
    }, 5000);
  }

  // ---------- Online: Firebase Realtime Database ----------
  var raw = null;          // state ruang (sudah dirapikan)
  var rawCached = false;   // true = dari salinan di perangkat (belum tersinkron dengan server)
  var fbOnline = false;
  var wasOnline = false;
  var dropped = false;
  var saveCacheTimer = null;
  var counts = { display: 0, controller: 0, remote: 0 };

  function cloudState() {
    var s = {};
    for (var k in raw) if (Object.prototype.hasOwnProperty.call(raw, k)) s[k] = raw[k];
    s.serverTz = (raw.display && raw.display.timezone) || localTz();
    s.serverNow = ST.now();
    s.clients = { display: counts.display, controller: counts.controller, remote: counts.remote };
    s.pin = false;
    s.cloud = true;
    s.version = 'online';
    s.bridge = { enabled: false, roomId: '', apiKeySet: false, status: 'off', statusText: '', statusAt: 0 };
    return s;
  }

  function connectCloud(role) {
    if (!db) { setConnected(false); return; }
    var R = ST.room.id;
    if (!R) {
      if (role === 'controller' || role === 'home') return; // halaman tsb. menangani sendiri
      ST.block('Belum terhubung ke ruang show',
        role === 'remote'
          ? 'Scan QR "Remote HP" dari controller FOH (tombol Hubungkan HP) untuk membuka remote.'
          : 'Buka link "Layar panggung" dari controller FOH (tombol Hubungkan HP), atau scan QR-nya.');
      return;
    }
    keepRoomInUrl(role === 'controller' || role === 'remote');
    if ((role === 'controller' || role === 'remote') && ST.room.key) ST.rememberRoom();

    // Salinan terakhir di perangkat: layar & controller tetap tampil walau dibuka ulang saat sinyal putus.
    var cacheName = 'st_cache_' + R;
    ST.offset = +ls('st_offset') || 0;
    try {
      var cached = JSON.parse(ls(cacheName) || 'null');
      if (cached) { raw = E.normalize(cached, { cloud: true }); rawCached = true; emit(cloudState()); }
    } catch (e) { /* abaikan */ }

    db.ref('.info/serverTimeOffset').on('value', function (snap) {
      ST.offset = +snap.val() || 0;
      lsSet('st_offset', String(ST.offset));
    });

    var presence = role === 'preview' || role === 'home' ? null : db.ref('rooms/' + R + '/p').push();
    db.ref('.info/connected').on('value', function (snap) {
      var on = fbOnline = !!snap.val();
      setConnected(on && !!raw && !rawCached);
      var loud = role === 'controller' || role === 'remote';
      if (loud && !on && wasOnline) {
        dropped = true;
        ST.toast('Sinyal internet putus — timer di layar tetap berjalan. Perubahan dikirim otomatis saat sinyal kembali.', 'err');
      }
      if (loud && on && dropped) { dropped = false; ST.toast('Tersambung lagi — perubahan sudah dikirim'); }
      if (on) wasOnline = true;
      if (on && presence) {
        presence.onDisconnect().remove();
        presence.set(role === 'controller' || role === 'remote' || role === 'display' ? role : 'other');
      }
    });
    db.ref('rooms/' + R + '/p').on('value', function (snap) {
      var v = snap.val() || {};
      counts = { display: 0, controller: 0, remote: 0 };
      for (var k in v) if (counts[v[k]] !== undefined) counts[v[k]]++;
      if (raw) emit(cloudState());
    });

    var missing = false, missingTimer = null;
    db.ref('rooms/' + R + '/s').on('value', function (snap) {
      var v = snap.val();
      if (!v) {
        // Server menyatakan ruang kosong: tunggu sebentar, lalu anggap ruang sudah dihapus.
        missing = true;
        clearTimeout(missingTimer);
        missingTimer = setTimeout(function () {
          if (!missing) return;
          lsSet(cacheName, '');
          if (ls('st_room') === R) ST.forgetRoom();
          ST.block('Ruang show tidak ditemukan', 'Ruang ini sudah dihapus atau link tidak berlaku. Minta link terbaru dari controller FOH.');
        }, 3000);
        return;
      }
      missing = false;
      raw = E.normalize(v, { cloud: true });
      rawCached = false;
      setConnected(fbOnline);
      emit(cloudState());
      clearTimeout(saveCacheTimer);
      scheduleSweep();
      saveCacheTimer = setTimeout(function () { try { localStorage.setItem(cacheName, JSON.stringify(v)); } catch (e) { /* penuh */ } }, 600);
    }, function (err) {
      ST.block('Tidak bisa membuka ruang', (err && err.message) || 'Akses ditolak');
    });

    if (role === 'controller' && ST.room.key) listenCommands(R, ST.room.key);
  }

  // Perintah dari QLab / Companion lewat REST (mode online) — dijalankan oleh controller yang terbuka.
  function listenCommands(R, K) {
    db.ref('cmd/' + R + '/' + K).on('child_added', function (snap) {
      var claimed = null;
      snap.ref.transaction(function (cur) {
        if (cur === null) return; // sudah diambil controller lain
        claimed = cur;
        return null;
      }, function (err, committed) {
        if (err || !committed || !claimed) return;
        if (!(ST.now() - (+claimed.t || 0) < 20000)) return; // perintah basi (controller sempat tertutup)
        var name = E.normalizeAction(claimed.a || claimed.action);
        if (!E.isExternal(name)) return;
        var src = claimed.p && typeof claimed.p === 'object' ? claimed.p : claimed;
        var p = {};
        for (var k in src) if (k !== 'a' && k !== 'action' && k !== 't' && k !== 'p') p[k] = src[k];
        cloudExec(name, p, 'QLab', true);
      }, false);
    });
  }

  // ═════════════════════════ Kirim perintah ═════════════════════════
  function getPin() { return ls('st_pin'); }
  function setPin(p) { lsSet('st_pin', p); }

  function post(action, params, retried, silent) {
    var headers = { 'Content-Type': 'application/json' };
    var pin = getPin();
    if (pin) headers['X-Pin'] = pin;
    return fetch('/api/action', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ action: action, params: params || {}, from: ST.from })
    }).then(function (r) {
      if (r.status === 401 && !retried && !silent) {
        var p = window.prompt('Masukkan PIN Stage Timer:');
        if (p) { setPin(p.trim()); return post(action, params, true, silent); }
      }
      return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; });
    }).then(function (j) {
      if (j && j.ok === false && !silent) ST.toast(j.error || 'Gagal', 'err');
      return j;
    }).catch(function () {
      if (!silent) ST.toast('Tidak terhubung ke server', 'err');
      return { ok: false };
    });
  }

  function fail(msg, silent) {
    if (!silent) ST.toast(msg, 'err');
    return Promise.resolve({ ok: false, error: msg });
  }

  // Jalankan perintah di browser, lalu tulis bagian state yang berubah ke database.
  function cloudExec(action, params, from, silent) {
    if (!db || !ST.room.id) return fail('Belum terhubung ke ruang show', silent);
    if (!ST.room.key) return fail('Link ini hanya untuk melihat. Minta link controller / HP dari FOH.', silent);
    if (!raw) return fail('Belum terhubung — tunggu sebentar', silent);
    if (rawCached) return fail('Offline — perangkat ini belum tersinkron dengan ruang. Perubahan bisa dikirim setelah sinyal kembali.', silent);
    var S = clean(raw);
    var r = E.exec(S, action, params || {}, from, { now: ST.now(), cloud: true });
    if (!r.ok) return fail(r.error, silent);

    var R = ST.room.id, base = 'rooms/' + R + '/s/', upd = {}, k;
    for (k in S) if (JSON.stringify(S[k]) !== JSON.stringify(raw[k])) upd[base + k] = clean(S[k]);
    for (k in raw) if (!(k in S)) upd[base + k] = null;
    r.removedDocs.forEach(function (d) { upd['rooms/' + R + '/f/' + (d.file || d.id)] = null; });
    upd['proof/' + R] = proof();

    var result = r.data ? { ok: true, data: r.data } : { ok: true };
    var write = db.ref().update(upd).then(function () { return result; }, function (e) {
      var denied = /permission/i.test(String(e && (e.code || e.message)));
      return fail(denied ? 'Ditolak database — kunci kontrol tidak cocok. Buka ulang link controller.' : 'Gagal menyimpan: ' + ((e && e.message) || e), silent);
    });
    // Saat offline, perubahan sudah tampil lokal & dikirim begitu online lagi — jangan tahan UI.
    var soon = new Promise(function (resolve) { setTimeout(function () { resolve(result); }, 1500); });
    return Promise.race([write, soon]);
  }

  /** Kirim perintah. opts.silent = tanpa notifikasi & tanpa minta PIN. */
  ST.send = function (action, params, opts) {
    var silent = !!(opts && opts.silent);
    return ST.ready.then(function (mode) {
      return mode === 'cloud' ? cloudExec(action, params, ST.from, silent) : post(action, params, false, silent);
    });
  };
  ST.pinHeader = function () { var p = getPin(); return p ? { 'X-Pin': p } : {}; };
  ST.askPin = function () {
    var p = window.prompt('Masukkan PIN Stage Timer:');
    if (p) { setPin(p.trim()); return true; }
    return false;
  };

  // ═════════════════════════ Dokumen (mode online) ═════════════════════════
  // File disimpan di Realtime Database sebagai potongan base64 (paket gratis Firebase).
  var CLOUD_MAX = 25 * 1024 * 1024;
  var CHUNK = 600 * 1024;
  var CLOUD_TYPES = {
    pdf: ['pdf', 'application/pdf'], jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'],
    png: ['image', 'image/png'], webp: ['image', 'image/webp'], gif: ['image', 'image/gif']
  };
  var OFFICE = ['ppt', 'pptx', 'pps', 'ppsx', 'key', 'odp', 'doc', 'docx', 'rtf', 'odt', 'pages', 'xls', 'xlsx', 'ods', 'numbers'];
  ST.cloudMaxMb = CLOUD_MAX / 1048576;

  function toB64(u8) {
    var s = '', step = 0x8000;
    for (var i = 0; i < u8.length; i += step) s += String.fromCharCode.apply(null, u8.subarray(i, i + step));
    return btoa(s);
  }
  function fromB64(b) {
    var s = atob(b), u8 = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  }
  function readFile(file) {
    if (file.arrayBuffer) return file.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error || new Error('File tidak terbaca')); };
      fr.readAsArrayBuffer(file);
    });
  }

  /** Upload ke ruang online. onProgress(0..1). Hasil: { ok, error? } */
  ST.uploadCloud = function (file, onProgress, logoSlot) {
    var ext = String(file.name.split('.').pop() || '').toLowerCase();
    var t = CLOUD_TYPES[ext];
    if (!t) {
      return Promise.resolve({ ok: false, error: OFFICE.indexOf(ext) >= 0
        ? file.name + ': versi online belum bisa membuka file Office. Simpan sebagai PDF dulu (File → Save As / Export → PDF), lalu upload PDF-nya.'
        : file.name + ': format belum didukung. Pakai PDF atau gambar (JPG/PNG).' });
    }
    if (file.size > CLOUD_MAX) return Promise.resolve({ ok: false, error: file.name + ' terlalu besar untuk versi online (maks ' + ST.cloudMaxMb + ' MB). Perkecil PDF-nya, atau pakai server lokal.' });
    if (!file.size) return Promise.resolve({ ok: false, error: 'File kosong' });
    if (!db || !ST.room.key) return Promise.resolve({ ok: false, error: 'Tidak punya akses kontrol' });
    if (rawCached || !fbOnline) return Promise.resolve({ ok: false, error: 'Upload butuh sinyal internet — coba lagi saat online' });
    var R = ST.room.id;
    var id = E.uid() + E.uid();
    return readFile(file).then(function (buf) {
      var bytes = new Uint8Array(buf);
      var n = Math.ceil(bytes.length / CHUNK), i = 0;
      function next() {
        if (i >= n) return Promise.resolve();
        var upd = {};
        upd['rooms/' + R + '/f/' + id + '/' + i] = toB64(bytes.subarray(i * CHUNK, (i + 1) * CHUNK));
        upd['proof/' + R] = proof();
        return db.ref().update(upd).then(function () { i++; if (onProgress) onProgress(i / n); return next(); });
      }
      return next().then(function () {
        if (logoSlot) return cloudExec('logo_set', { slot: logoSlot, id: id, mime: file.type || t[1], size: file.size, chunks: n }, ST.from, true);
        return cloudExec('doc_add', { id: id, name: file.name, kind: t[0], mime: file.type || t[1], size: file.size, chunks: n }, ST.from, true);
      });
    }).then(function (r) {
      if (r && r.ok) return { ok: true, id: id };
      throw new Error((r && r.error) || 'gagal mendaftarkan dokumen');
    }).catch(function (e) {
      var upd = {};
      upd['rooms/' + R + '/f/' + id] = null;
      upd['proof/' + R] = proof();
      db.ref().update(upd).catch(function () { /* abaikan */ });
      return { ok: false, error: 'Upload gagal: ' + ((e && e.message) || e) };
    });
  };

  // ═════════════════════════ File dokumen & logo ═════════════════════════
  var urlCache = {};   // idFile → Promise<URL>
  var urlDone = {};    // idFile → URL yang sudah jadi
  var FILE_CACHE = 'st-files-v1';
  function fileKey(fid) { return '/__stfile/' + ST.room.id + '/' + fid; }
  function cacheGet(fid) {
    if (!window.caches) return Promise.resolve(null);
    return caches.open(FILE_CACHE)
      .then(function (c) { return c.match(fileKey(fid)); })
      .then(function (r) { return r ? r.blob() : null; })
      .catch(function () { return null; });
  }
  function cachePut(fid, blob) {
    if (!window.caches) return;
    caches.open(FILE_CACHE).then(function (c) {
      return c.put(fileKey(fid), new Response(blob, { headers: { 'Content-Type': blob.type || 'application/octet-stream' } }));
    }).catch(function () { /* penyimpanan penuh */ });
  }

  /** URL file dokumen / logo untuk ditampilkan (Promise). Versi online: disimpan juga di perangkat untuk dipakai offline. */
  ST.docUrl = function (doc) {
    var fid = doc.file || doc.id;
    if (ST.mode !== 'cloud') {
      var u = '/media/' + encodeURIComponent(doc.file);
      urlDone[fid] = u;
      urlCache[fid] = Promise.resolve(u);
      return urlCache[fid];
    }
    if (urlCache[fid]) return urlCache[fid];
    var type = doc.mime || (doc.kind === 'pdf' ? 'application/pdf' : 'image/png');
    var p = cacheGet(fid).then(function (blob) {
      if (blob && blob.size) return blob;
      if (!db) throw new Error('Offline');
      return db.ref('rooms/' + ST.room.id + '/f/' + fid).once('value').then(function (snap) {
        var parts = E.toArray(snap.val()) || [];
        if (!parts.length || (doc.chunks && parts.length !== doc.chunks)) throw new Error('File belum lengkap atau sudah dihapus');
        var b = new Blob(parts.map(fromB64), { type: type });
        cachePut(fid, b);
        return b;
      });
    }).then(function (blob) {
      var url = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: type }));
      urlDone[fid] = url;
      return url;
    });
    urlCache[fid] = p;
    p.then(null, function () { delete urlCache[fid]; });
    return p;
  };

  // Lepaskan memori untuk file yang sudah dihapus dari daftar.
  var sweepTimer = null;
  function scheduleSweep() {
    clearTimeout(sweepTimer);
    sweepTimer = setTimeout(sweepFiles, 1500);
  }
  function sweepFiles() {
    var s = ST.state;
    if (!s || rawCached) return;
    var live = {};
    (s.docs || []).forEach(function (d) { if (d.kind !== 'text') live[d.file || d.id] = 1; });
    var logos = s.logos || {};
    Object.keys(logos).forEach(function (k) { if (logos[k]) live[logos[k].file || logos[k].id] = 1; });
    Object.keys(urlCache).forEach(function (fid) {
      if (live[fid]) return;
      var u = urlDone[fid];
      if (u) {
        if (window.STDoc && window.STDoc.forget) window.STDoc.forget(u);
        if (u.indexOf('blob:') === 0) { try { URL.revokeObjectURL(u); } catch (e) { /* abaikan */ } }
      }
      delete urlCache[fid];
      delete urlDone[fid];
    });
    if (ST.mode === 'cloud' && window.caches) {
      var pre = location.origin + '/__stfile/' + ST.room.id + '/';
      caches.open(FILE_CACHE).then(function (c) {
        return c.keys().then(function (keys) {
          keys.forEach(function (req) { if (req.url.indexOf(pre) === 0 && !live[req.url.slice(pre.length)]) c.delete(req); });
        });
      }).catch(function () { /* abaikan */ });
    }
  }

  /** Unggah logo acara / tim. Gambar diperkecil dulu (maks 1200 px, PNG). */
  ST.uploadLogo = function (slot, file) {
    return shrinkImage(file, 1200).then(function (blob) {
      if (ST.mode === 'cloud') {
        var f;
        try { f = new File([blob], 'logo.png', { type: 'image/png' }); } catch (e) { f = blob; f.name = 'logo.png'; }
        return ST.uploadCloud(f, null, slot);
      }
      function send(retried) {
        return fetch('/api/upload?purpose=logo&name=logo.png&slot=' + encodeURIComponent(slot), {
          method: 'POST',
          headers: Object.assign({ 'Content-Type': 'application/octet-stream' }, ST.pinHeader()),
          body: blob
        }).then(function (r) {
          if (r.status === 401 && !retried && ST.askPin()) return send(true);
          return r.json();
        });
      }
      return send(false);
    }).catch(function (e) { return { ok: false, error: (e && e.message) || 'Upload logo gagal' }; });
  };
  function shrinkImage(file, max) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || 1000, h = img.naturalHeight || 1000;
        var sc = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * sc));
        c.height = Math.max(1, Math.round(h * sc));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { if (b) resolve(b); else reject(new Error('Gambar tidak bisa diproses')); }, 'image/png');
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('File bukan gambar yang bisa dibuka')); };
      img.src = url;
    });
  }

  /** Hapus ruang online beserta semua filenya (membebaskan penyimpanan). */
  ST.deleteRoom = function () {
    if (ST.mode !== 'cloud' || !db || !ST.room.key) return Promise.resolve({ ok: false, error: 'Tidak punya akses' });
    var R = ST.room.id, upd = {};
    upd['rooms/' + R + '/s'] = null;
    upd['rooms/' + R + '/f'] = null;
    upd['proof/' + R] = proof();
    return db.ref().update(upd).then(function () {
      lsSet('st_cache_' + R, '');
      ST.forgetRoom();
      if (window.caches) caches.delete(FILE_CACHE).catch(function () { /* abaikan */ });
      return { ok: true };
    }, function (e) { return { ok: false, error: (e && e.message) || 'Gagal menghapus' }; });
  };

  // ═════════════════════════ Notifikasi kecil ═════════════════════════
  var toastEl = null;
  var toastTimer = null;
  ST.toast = function (msg, kind) {
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.className = 'toast show' + (kind === 'err' ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.className = 'toast' + (kind === 'err' ? ' err' : ''); }, kind === 'err' ? 4200 : 2600);
  };

  // ---------- Salin teks (juga jalan di http non-localhost) ----------
  ST.copy = function (text) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) { /* abaikan */ }
      document.body.removeChild(ta);
      ST.toast('Disalin');
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { ST.toast('Disalin'); }, fallback);
    } else fallback();
  };

  // ---------- Alamat dasar untuk perangkat lain (mode lokal) ----------
  ST.baseUrl = function (info, ip) {
    var h = location.hostname;
    var local = h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
    if (!local && !ip) return location.origin;
    var addr = ip || (info && info.ips && info.ips[0]) || h;
    return 'http://' + addr + ':' + ((info && info.port) || location.port || 80);
  };
})();
