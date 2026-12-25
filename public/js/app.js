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
  var ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789';
  function randomId(n) {
    var a = new Uint8Array(n), s = '';
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < n; i++) s += ALPHA.charAt(a[i] % ALPHA.length);
    return s;
  }
  function clean(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }

  // ═════════════════════════ Deteksi mode ═════════════════════════
  // Firebase Hosting menyediakan /__/firebase/init.json; server lokal tidak.
  var db = null, auth = null;
  ST.sigId = randomId(12);
  ST.ready = fetch('/__/firebase/init.json', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; })
    .then(function (cfg) {
      if (!cfg || !cfg.projectId) { ST.mode = 'local'; readLocalKey(); return localGate().then(function () { return 'local'; }); }
      ST.mode = 'cloud';
      readRoom();
      return cloudInit(cfg).then(function () {
        return ST.skipLogin ? 'cloud' : requireLogin().then(adoptMyRoom).then(function () { return 'cloud'; });
      }, function (e) {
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
      .then(function () { return Promise.all([loadScript(base + 'firebase-database-compat.js'), loadScript(base + 'firebase-auth-compat.js')]); })
      .then(function () {
        if (!cfg.databaseURL) cfg.databaseURL = 'https://' + cfg.projectId + '-default-rtdb.asia-southeast1.firebasedatabase.app';
        ST.databaseURL = cfg.databaseURL;
        ST.apiKey = cfg.apiKey;
        ST.emu = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
        // authDomain bawaan (…firebaseapp.com): hanya domain itu yang terdaftar di klien OAuth Google
        var app = window.firebase.apps.length ? window.firebase.app() : window.firebase.initializeApp(cfg);
        db = app.database();
        auth = app.auth();
        if (ST.emu) {
          auth.useEmulator('http://127.0.0.1:9099', { disableWarnings: true });
          db.useEmulator('127.0.0.1', 9000);
          ST.databaseURL = 'http://127.0.0.1:9000';
        }
        if ('serviceWorker' in navigator && location.protocol === 'https:') {
          navigator.serviceWorker.register('/sw.js').catch(function () { /* abaikan */ });
        }
      });
  }

  // ═════════════════════════ Login Google (mode online) ═════════════════════════
  // Hanya email yang terdaftar (allow/…) atau admin (admins/…) yang bisa membuka ruang mana pun.
  ST.emailKey = function (e) { return String(e || '').trim().toLowerCase().replace(/\./g, ','); };
  var ACC_DAYS = 30;

  function checkAccess(user) {
    var k = ST.emailKey(user.email);
    var read = function (p) { return db.ref(p + '/' + k).once('value').then(function (s) { return s.val(); }, function () { return null; }); };
    return Promise.all([read('admins'), read('allow')]).then(function (v) {
      return { admin: v[0] === true, allowed: v[0] === true || !!v[1] };
    });
  }
  function accCacheKey(user) { return 'st_acc_' + user.uid; }

  function requireLogin() {
    return new Promise(function (resolve) {
      var done = false;
      function ok(user, acc) {
        ST.user = { email: user.email, name: user.displayName || '', photo: user.photoURL || '', admin: !!acc.admin, uid: user.uid };
        hideLogin();
        if (!done) { done = true; resolve(); }
      }
      auth.onAuthStateChanged(function (user) {
        if (!user) {
          if (done) { location.reload(); return; }
          showLogin('login');
          return;
        }
        if (!user.emailVerified) { showLogin('denied', user.email); return; }
        // Akses terakhir yang sudah dicek: dipakai saat offline, lalu dicek ulang di latar belakang.
        var cached = null;
        try { cached = JSON.parse(ls(accCacheKey(user)) || 'null'); } catch (e) { cached = null; }
        var fresh = cached && cached.allowed && Date.now() - cached.at < ACC_DAYS * 86400000;
        if (fresh) ok(user, cached);
        else showLogin('checking', user.email);
        checkAccess(user).then(function (acc) {
          if (acc.allowed) {
            lsSet(accCacheKey(user), JSON.stringify({ allowed: true, admin: acc.admin, at: Date.now() }));
            if (ST.user) ST.user.admin = acc.admin;
            ok(user, acc);
          } else {
            lsSet(accCacheKey(user), '');
            if (done) { auth.signOut(); return; }
            showLogin('denied', user.email);
          }
        });
      });
    });
  }

  ST.signIn = function () {
    var p = new window.firebase.auth.GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    return auth.signInWithPopup(p).catch(function (e) {
      var code = e && e.code;
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') return auth.signInWithRedirect(p);
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        ST.toast(code === 'auth/operation-not-allowed' || code === 'auth/configuration-not-found'
          ? 'Login Google belum diaktifkan di Firebase Console' : 'Login gagal: ' + ((e && e.message) || code), 'err');
      }
    });
  };
  ST.signOut = function () {
    if (ST.mode === 'local') {
      return fetch('/api/app/logout', { method: 'POST', headers: ST.pinHeader() }).then(function () { location.reload(); });
    }
    if (ST.user) lsSet('st_acc_' + ST.user.uid, '');
    return auth ? auth.signOut().then(function () { location.reload(); }) : Promise.resolve();
  };
  ST.getRefreshToken = function () {
    var u = auth && auth.currentUser;
    return u ? u.getIdToken().then(function () { return u.refreshToken; }) : Promise.resolve('');
  };

  // Daftar email kru (khusus admin)
  ST.watchAllowed = function (fn) {
    var ref = db.ref('allow');
    var cb = ref.on('value', function (s) {
      var v = s.val() || {}, out = [];
      for (var k in v) out.push({ key: k, email: k.replace(/,/g, '.'), at: (v[k] && v[k].at) || 0 });
      out.sort(function (a, b) { return a.email < b.email ? -1 : 1; });
      fn(out);
    }, function () { fn(null); });
    return function () { ref.off('value', cb); };
  };
  ST.setAllowed = function (email, on) {
    email = String(email || '').trim().toLowerCase();
    if (!/^[^\s@#$\[\]\/]+@[^\s@#$\[\]\/]+\.[a-z]{2,}$/.test(email)) return Promise.resolve({ ok: false, error: 'Alamat email tidak valid' });
    var ref = db.ref('allow/' + ST.emailKey(email));
    var p = on ? ref.set({ at: window.firebase.database.ServerValue.TIMESTAMP, by: (ST.user && ST.user.email) || '' }) : ref.remove();
    return p.then(function () { return { ok: true }; }, function (e) { return { ok: false, error: (e && e.message) || 'Gagal' }; });
  };

  // ---------- Layar login ----------
  var loginEl = null;
  function showLogin(kind, email) {
    function draw() {
      if (!loginEl) {
        loginEl = document.createElement('div');
        loginEl.id = 'st-login';
        loginEl.setAttribute('style', 'position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:24px;background:#0b0d11;color:#eef1f5;font-family:Arial,Helvetica,sans-serif;text-align:center');
        document.body.appendChild(loginEl);
      }
      var btn = 'display:inline-flex;align-items:center;gap:10px;height:48px;padding:0 22px;border-radius:10px;border:0;font:bold 16px Arial,Helvetica,sans-serif;cursor:pointer;';
      var html = '<div style="max-width:440px;width:100%;background:#161a21;border:1px solid #262c36;border-radius:18px;padding:34px 28px">' +
        '<div style="width:56px;height:56px;margin:0 auto 14px;border-radius:14px;background:#fff;color:#000;display:grid;place-items:center;font-size:30px;font-weight:bold">⏱</div>' +
        '<div style="font-size:22px;font-weight:bold;letter-spacing:.04em">STAGE TIMER</div>' +
        '<div style="font-size:13px;color:#8c96a5;margin:4px 0 24px">Matador TV · khusus kru</div>';
      if (kind === 'checking') {
        html += '<div style="color:#8c96a5">Memeriksa akses ' + escHtml(email) + '…</div>';
      } else if (kind === 'denied') {
        html += '<div style="font-size:16px;font-weight:bold;color:#ff8a8a;margin-bottom:8px">Akun belum diizinkan</div>' +
          '<div style="font-size:14px;color:#aab3c2;line-height:1.5;margin-bottom:20px"><b>' + escHtml(email) + '</b> belum terdaftar sebagai kru. Minta admin menambahkan email ini di <i>Pengaturan → Akun &amp; akses</i>.</div>' +
          '<button id="st-login-out" style="' + btn + 'background:#1d222b;color:#eef1f5;border:1px solid #343c4a">Ganti akun</button>';
      } else {
        html += '<div id="st-login-txt" style="font-size:14px;color:#aab3c2;margin-bottom:20px">Masuk dengan akun Google (Gmail) yang terdaftar sebagai kru.</div>' +
          '<button id="st-login-go" style="' + btn + 'background:#fff;color:#1f1f1f">' +
          '<svg width="20" height="20" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.2-8.5 2.2-6.3 0-11.6-4.1-13.5-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>' +
          'Masuk dengan Google</button>';
      }
      html += '</div>';
      loginEl.dataset.kind = kind;
      loginEl.innerHTML = html;
      var go = document.getElementById('st-login-go');
      if (go) go.onclick = ST.signIn;
      var out = document.getElementById('st-login-out');
      if (out) out.onclick = function () { auth.signOut(); };
    }
    if (document.body) draw(); else document.addEventListener('DOMContentLoaded', draw);
  }
  function hideLogin() { if (loginEl && loginEl.parentNode) loginEl.parentNode.removeChild(loginEl); loginEl = null; }
  function escHtml(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ═════════════════════════ Mode lokal: kunci perangkat & login aplikasi ═════════════════════════
  // Perangkat lain di jaringan (layar, HP, laptop lain) harus membuka link yang memuat kunci k=…
  ST.localKey = '';
  function readLocalKey() {
    var h = parseQs(location.hash), q = parseQs(location.search);
    var k = String(h.k || q.k || '').toLowerCase();
    if (/^[a-z0-9]{16,64}$/.test(k)) lsSet('st_lkey', k);
    else k = ls('st_lkey');
    ST.localKey = /^[a-z0-9]{16,64}$/.test(k) ? k : '';
  }
  // Link baru dengan kunci lain ditempel di tab yang sama → muat ulang memakai kunci itu
  window.addEventListener('hashchange', function () {
    var k = String(parseQs(location.hash).k || '').toLowerCase();
    if (ST.mode !== 'cloud' && /^[a-z0-9]{16,64}$/.test(k) && k !== ST.localKey) { lsSet('st_lkey', k); location.reload(); }
  });
  function localGate() {
    return fetch('/api/app/status', { cache: 'no-store', headers: ST.pinHeader() })
      .then(function (r) { return r.json(); })
      .catch(function () { return null; })
      .then(function (st) {
        if (!st) return; // server belum menjawab: biarkan koneksi biasa mencoba ulang
        ST.app = st;
        if (st.key && !ST.localKey) { ST.localKey = st.key; }
        if (st.needLogin) return waitAppLogin(st);
        if (!st.keyOk) {
          ST.block('Perangkat belum dipasangkan', 'Buka link atau scan QR dari controller FOH (tombol Hubungkan HP). Link tersebut memuat kunci akses untuk perangkat ini.');
          return new Promise(function () {});
        }
      });
  }
  function waitAppLogin(st) {
    showAppLogin(st);
    return new Promise(function () {
      setInterval(function () {
        fetch('/api/app/status', { cache: 'no-store', headers: ST.pinHeader() }).then(function (r) { return r.json(); })
          .then(function (j) { if (j && !j.needLogin) location.reload(); }, function () {});
      }, 2000);
    });
  }
  function showAppLogin(st) {
    function draw() {
      showLogin('login');
      var go = document.getElementById('st-login-go');
      if (!go) return;
      document.getElementById('st-login-txt').textContent = st.local
        ? 'Aplikasi ini perlu login sekali dengan akun Google kru. Browser akan terbuka untuk login, lalu kembali ke sini otomatis. Setelah itu bisa dipakai tanpa internet.'
        : 'Login dilakukan di komputer FOH (yang menjalankan aplikasi).';
      if (!st.local) { go.style.display = 'none'; return; }
      go.onclick = function () {
        fetch('/api/app/login-start', { method: 'POST' }).then(function (r) { return r.json(); }).then(function (j) {
          if (j && j.url) { window.open(j.url, '_blank'); ST.toast('Lanjutkan login di browser yang terbuka'); }
          else ST.toast((j && j.error) || 'Tidak bisa memulai login', 'err');
        }, function () { ST.toast('Server tidak menjawab', 'err'); });
      };
    }
    if (document.body) draw(); else document.addEventListener('DOMContentLoaded', draw);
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
  // ---------- Ruang aktif akun ini (me/<uid>): dipakai bersama aplikasi Mac/Windows & web ----------
  // Membuka halaman tanpa link → masuk ke ruang aktif. Membuka link ruang / membuat ruang di controller →
  // ruang itu menjadi ruang aktif, dan aplikasi desktop yang login dengan akun yang sama ikut pindah.
  var myRoomKnown = null; // isi me/<uid> saat halaman dibuka (null = belum ada / tidak terbaca)
  function myRef() { var u = auth && auth.currentUser; return db && u ? db.ref('me/' + u.uid) : null; }
  function adoptMyRoom() {
    var ref = myRef(), h = parseQs(location.hash), q = parseQs(location.search);
    ST.explicitRoom = RX_ROOM.test(String(h.r || q.r || '').toLowerCase());
    if (!ref) return;
    var read = ref.once('value').then(function (s) { return s.val(); }, function () { return null; });
    var late = new Promise(function (resolve) { setTimeout(function () { resolve(undefined); }, 3000); }); // offline: jangan menunggu
    return Promise.race([read, late]).then(function (v) {
      if (v === undefined) return;
      myRoomKnown = v && RX_ROOM.test(v.room) && RX_KEY.test(v.key) ? v : false;
      if (myRoomKnown && !ST.explicitRoom && myRoomKnown.room !== ST.room.id) {
        ST.room = { id: myRoomKnown.room, key: myRoomKnown.key };
        ST.viewOnly = false;
      }
    });
  }
  function claimMyRoom() {
    var ref = myRef();
    if (!ref || !ST.room.id || !ST.room.key) return;
    if (myRoomKnown && myRoomKnown.room === ST.room.id) return;
    myRoomKnown = { room: ST.room.id, key: ST.room.key };
    ref.set({ room: ST.room.id, key: ST.room.key, at: window.firebase.database.ServerValue.TIMESTAMP }).catch(function () { /* abaikan */ });
  }

  /** Simpan ruang di perangkat ini (controller/HP), supaya halaman bisa dibuka ulang tanpa link. */
  ST.rememberRoom = function () {
    if (ST.room.id && ST.room.key) { lsSet('st_room', ST.room.id); lsSet('st_key', ST.room.key); }
  };
  ST.forgetRoom = function () { lsSet('st_room', ''); lsSet('st_key', ''); };

  /** Link ke halaman lain. withKey = sertakan kunci kontrol (controller & HP). */
  ST.link = function (page, withKey, query) {
    if (ST.mode !== 'cloud') return page + (query || '') + (ST.localKey ? '#k=' + ST.localKey : '');
    var h = '#r=' + ST.room.id + (withKey && ST.room.key ? '&k=' + ST.room.key : '');
    return location.origin + page + (query || '') + h;
  };
  function keepRoomInUrl(withKey) {
    if (parseQs(location.hash).r || !ST.room.id || !window.history || !history.replaceState) return;
    var h = '#r=' + ST.room.id + (withKey && ST.room.key ? '&k=' + ST.room.key : '');
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch (e) { /* abaikan */ }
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
        claimMyRoom();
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
      es = new EventSource(ST.remoteBase + '/events?role=' + encodeURIComponent(role) + '&sid=' + ST.sigId + (ST.localKey ? '&k=' + ST.localKey : ''));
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
      es.addEventListener('sig', function (e) {
        var m; try { m = JSON.parse(e.data); } catch (err) { return; }
        sigDeliver(m);
      });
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
  var cloudShares = [], cloudDevices = [];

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
    s.shares = cloudShares;
    s.devices = cloudDevices;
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
    // Controller yang dibuka lewat link ruang (atau belum ada ruang aktif) → jadikan ruang aktif akun ini.
    if (role === 'controller' && ST.room.key && (ST.explicitRoom || myRoomKnown === false)) claimMyRoom();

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

    // Share layar yang aktif & kamera yang tersedia di komputer layar
    db.ref('rooms/' + R + '/shares').on('value', function (snap) {
      var v = snap.val() || {};
      cloudShares = Object.keys(v).map(function (k) { return { id: k, name: String((v[k] && v[k].name) || 'Laptop'), kind: v[k] && v[k].kind === 'out' ? 'out' : '' }; });
      if (raw) emit(cloudState());
    });
    db.ref('rooms/' + R + '/dev').on('value', function (snap) {
      var v = snap.val() || {}, seen = {};
      cloudDevices = [];
      Object.keys(v).forEach(function (k) {
        (E.toArray(v[k] && v[k].cams) || []).forEach(function (c) { if (c && !seen[c]) { seen[c] = 1; cloudDevices.push(String(c)); } });
      });
      if (raw) emit(cloudState());
    });
    var inbox = db.ref('rooms/' + R + '/sig/' + ST.sigId);
    inbox.onDisconnect().remove();
    inbox.on('child_added', function (snap) {
      var m = snap.val();
      snap.ref.remove();
      if (m) sigDeliver(m);
    });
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
    var headers = Object.assign({ 'Content-Type': 'application/json' }, ST.pinHeader());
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
  ST.pinHeader = function () {
    var h = {}, p = getPin();
    if (p) h['X-Pin'] = p;
    if (ST.localKey) h['X-Key'] = ST.localKey;
    return h;
  };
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
      var u = '/media/' + encodeURIComponent(doc.file) + (ST.localKey ? '?k=' + ST.localKey : '');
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

  // ═════════════════════════ Sinyal WebRTC, share layar, daftar kamera ═════════════════════════
  var sigHandlers = [];
  function sigDeliver(m) { for (var i = 0; i < sigHandlers.length; i++) { try { sigHandlers[i](m); } catch (e) { if (window.console) console.error(e); } } }
  ST.sig = {
    on: function (fn) { sigHandlers.push(fn); },
    send: function (to, msg) {
      msg = Object.assign({}, msg, { from: ST.sigId });
      return ST.ready.then(function (mode) {
        if (mode === 'cloud') {
          msg.t = window.firebase.database.ServerValue.TIMESTAMP;
          return db.ref('rooms/' + ST.room.id + '/sig/' + to).push(clean(msg));
        }
        return fetch(ST.remoteBase + '/api/sig', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ST.pinHeader()), body: JSON.stringify({ to: to, msg: msg }) }).then(drain);
      });
    }
  };
  ST.remoteBase = '';
  /** Baca isi jawaban supaya koneksi HTTP langsung dilepas (tidak menumpuk di browser). */
  function drain(r) { return r.text().then(function () { return r; }, function () { return r; }); }
  /** Umumkan share layar dari perangkat ini. */
  ST.publishShare = function (name, on, kind) {
    return ST.ready.then(function (mode) {
      if (mode === 'cloud') {
        var ref = db.ref('rooms/' + ST.room.id + '/shares/' + ST.sigId);
        if (!on) return ref.remove();
        ref.onDisconnect().remove();
        var v = { name: String(name || 'Laptop').slice(0, 60), at: window.firebase.database.ServerValue.TIMESTAMP };
        if (kind === 'out') v.kind = 'out';
        return ref.set(v);
      }
      return fetch(ST.remoteBase + '/api/share', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ST.pinHeader()), body: JSON.stringify({ sid: ST.sigId, name: name, on: !!on, kind: kind || '' }) }).then(drain);
    });
  };
  /** Laporkan kamera / capture card yang terpasang di perangkat ini (nama saja). */
  ST.reportDevices = function (cams) {
    return ST.ready.then(function (mode) {
      if (mode === 'cloud') {
        if (!db || !ST.room.id) return;
        var ref = db.ref('rooms/' + ST.room.id + '/dev/' + ST.sigId);
        ref.onDisconnect().remove();
        return ref.set({ cams: cams.slice(0, 20), at: window.firebase.database.ServerValue.TIMESTAMP }).catch(function () {});
      }
      return fetch('/api/devices', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ST.pinHeader()), body: JSON.stringify({ sid: ST.sigId, cams: cams.slice(0, 20) }) }).then(drain).catch(function () {});
    });
  };
  ST.iceServers = function () {
    // STUN dipakai bila perangkat bisa berada di jaringan berbeda (versi online, atau aplikasi yang sedang tersinkron online).
    var cs = ST.state && ST.state.cloudSync;
    var net = ST.mode === 'cloud' || (cs && cs.status === 'online');
    return net ? [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }] : [];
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
