/*!
 * Stage Timer — koneksi browser ke server.
 *  - Menerima state real-time lewat Server-Sent Events (auto-reconnect)
 *  - Menyamakan jam perangkat dengan jam server (semua layar detiknya sama)
 *  - Mengirim perintah ke server
 */
(function () {
  'use strict';

  var ST = window.ST = { state: null, offset: 0, connected: false, from: 'FOH' };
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

  // ---------- Sinkron jam (gaya NTP: ambil sampel dengan jeda pulang-pergi terkecil) ----------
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

  // ---------- Koneksi real-time ----------
  ST.connect = function (role) {
    var es = null;
    var lastSeen = Date.now();

    function open() {
      if (es) { try { es.close(); } catch (e) { /* abaikan */ } }
      es = new EventSource('/events?role=' + encodeURIComponent(role || 'other'));
      es.onopen = function () { lastSeen = Date.now(); setConnected(true); syncTime(); };
      es.onmessage = function (e) {
        lastSeen = Date.now();
        var s;
        try { s = JSON.parse(e.data); } catch (err) { return; }
        if (!synced && s.serverNow) ST.offset = s.serverNow - Date.now();
        ST.state = s;
        setConnected(true);
        for (var i = 0; i < listeners.length; i++) {
          try { listeners[i](s); } catch (err) { if (window.console) console.error(err); }
        }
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
  };

  // ---------- Kirim perintah ----------
  function getPin() { try { return localStorage.getItem('st_pin') || ''; } catch (e) { return ''; } }
  function setPin(p) { try { localStorage.setItem('st_pin', p); } catch (e) { /* abaikan */ } }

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

  /** Kirim perintah. opts.silent = tanpa notifikasi & tanpa minta PIN. */
  ST.send = function (action, params, opts) { return post(action, params, false, !!(opts && opts.silent)); };
  ST.pinHeader = function () { var p = getPin(); return p ? { 'X-Pin': p } : {}; };
  ST.askPin = function () {
    var p = window.prompt('Masukkan PIN Stage Timer:');
    if (p) { setPin(p.trim()); return true; }
    return false;
  };

  // ---------- Notifikasi kecil ----------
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
    toastTimer = setTimeout(function () { toastEl.className = 'toast' + (kind === 'err' ? ' err' : ''); }, 2600);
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

  // ---------- Alamat dasar untuk perangkat lain ----------
  ST.baseUrl = function (info, ip) {
    var h = location.hostname;
    var local = h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
    if (!local && !ip) return location.origin;
    var addr = ip || (info && info.ips && info.ips[0]) || h;
    return 'http://' + addr + ':' + ((info && info.port) || location.port || 80);
  };
})();
