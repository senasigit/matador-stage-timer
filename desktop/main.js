/**
 * Stage Timer — aplikasi desktop (macOS & Windows).
 *  - Menjalankan server Stage Timer di komputer ini (mode wajib login Google kru).
 *  - Jendela controller FOH + layar panggung yang otomatis LAYAR PENUH di monitor kedua
 *    (saat aplikasi dibuka maupun saat monitor/HDMI dicolok), monitor bisa dipilih & diingat.
 *  - Kamera / capture card HDMI & share layar langsung diizinkan.
 *  - Isi aplikasi (tampilan & fitur) ikut ter-update dari versi online, ditandatangani & dicek.
 */
'use strict';
const {
  app, BrowserWindow, Menu, screen, shell, dialog, session, desktopCapturer,
  powerSaveBlocker, ipcMain, Notification, systemPreferences,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { fork } = require('child_process');
const { Updater } = require('./updater');

const ONLINE = (process.env.ST_ONLINE || 'https://matador-stage-timer.web.app').replace(/\/$/, '');
const TEST = process.env.ST_DESKTOP_TEST === '1';
const IS_MAC = process.platform === 'darwin';

if (process.env.ST_USER_DATA) app.setPath('userData', process.env.ST_USER_DATA);
if (!app.requestSingleInstanceLock()) app.exit(0);

const USER = app.getPath('userData');
const CFG_FILE = path.join(USER, 'config.json');
const LOG_DIR = path.join(USER, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

let cfg = { port: 3000, oscPort: 7777, displayId: null, displayLabel: '', autoDisplay: true };
try { Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'))); } catch (e) { /* pertama kali */ }
if (process.env.ST_PORT) cfg.port = +process.env.ST_PORT;
if (process.env.ST_OSC_PORT) cfg.oscPort = +process.env.ST_OSC_PORT;
function saveCfg() { try { fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2)); } catch (e) { log('config: ' + e.message); } }

const logFile = path.join(LOG_DIR, 'main.log');
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.1');
    fs.appendFileSync(logFile, line);
  } catch (e) { /* abaikan */ }
  if (!app.isPackaged || TEST) process.stdout.write(line);
}

const bundledDir = app.isPackaged ? path.join(process.resourcesPath, 'content') : path.join(__dirname, 'content');
const updater = new Updater({
  bundledDir,
  root: path.join(USER, 'content'),
  online: ONLINE,
  log,
  onReady: info => { pendingUpdate = info; notify('Update Stage Timer siap', 'Dipakai saat aplikasi dibuka lagi, atau pilih menu Bantuan → Mulai ulang untuk update.'); buildMenu(); },
  onShell: sh => {
    if (shellUpdate && shellUpdate.version === sh.version) return;
    shellUpdate = sh;
    notify('Versi baru Stage Timer ' + sh.version, 'Klik untuk mengunduh installer-nya sekarang.', downloadShell);
    buildMenu();
  },
});

let server = null, port = null, content = null, ctlWin = null, dispWin = null, dispOnId = null, psb = null;
let pendingUpdate = null, shellUpdate = null, quitting = false, restarting = false;
const base = () => `http://127.0.0.1:${port}`;

// ───────────────────────── Server ─────────────────────────
function spawnServer(dir, p) {
  return new Promise((resolve, reject) => {
    const out = fs.openSync(path.join(LOG_DIR, 'server.log'), 'a');
    const child = fork(path.join(dir, 'server.js'), [], {
      cwd: dir,
      env: Object.assign({}, process.env, {
        ELECTRON_RUN_AS_NODE: '1', PORT: String(p), OSC_PORT: String(cfg.oscPort),
        ST_APP: '1', ST_DATA_DIR: path.join(USER, 'data'), ST_ONLINE: ONLINE,
      }),
      stdio: ['ignore', out, out, 'ipc'],
    });
    let ready = false;
    child.on('message', m => {
      if (m && m.ready) { ready = true; resolve(child); }
      if (m && m.error && !ready) { const e = new Error(m.error); e.code = m.error; reject(e); }
    });
    child.on('exit', code => {
      if (!ready) { const e = new Error('server berhenti (' + code + ')'); e.code = e.code || 'EXIT'; reject(e); return; }
      if (server === child) onServerDied(code);
    });
  });
}

async function startServer() {
  content = updater.pick();
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let p = cfg.port; p < cfg.port + 10; p++) {
      try {
        server = await spawnServer(content.dir, p);
        port = p;
        log(`server siap di port ${p}, isi build ${content.build}${content.bundled ? ' (bawaan)' : ''}`);
        return;
      } catch (e) {
        if (e.code === 'EADDRINUSE') { log(`port ${p} dipakai, coba berikutnya`); continue; }
        log('server gagal: ' + e.message);
        break;
      }
    }
    if (content.bundled) break;
    // Isi hasil update tidak mau jalan → tandai rusak, kembali ke versi sebelumnya
    updater.markBad(content.build);
    content = updater.pick();
  }
  throw new Error('Server Stage Timer tidak bisa dijalankan. Lihat log: ' + LOG_DIR);
}

function onServerDied(code) {
  if (quitting || restarting) return;
  log('server berhenti tiba-tiba (' + code + '), menjalankan ulang…');
  server = null;
  setTimeout(() => {
    startServer().then(reloadWindows, e => dialog.showErrorBox('Stage Timer', e.message));
  }, 800);
}

function stopServer() {
  return new Promise(resolve => {
    const c = server;
    server = null;
    if (!c || c.exitCode !== null) return resolve();
    const t = setTimeout(() => { try { c.kill(); } catch (e) { /* abaikan */ } resolve(); }, 3000);
    c.once('exit', () => { clearTimeout(t); resolve(); });
    try { c.disconnect(); } catch (e) { try { c.kill(); } catch (err) { /* abaikan */ } }
  });
}

function reloadWindows() {
  if (ctlWin && !ctlWin.isDestroyed()) {
    // buka lagi halaman yang sedang dipakai (Beranda / Stage Timer / Produksi)
    let page = '/';
    try { const u = new URL(ctlWin.webContents.getURL()); if (isLocal(u.href)) page = u.pathname + u.search + u.hash; } catch (e) { /* abaikan */ }
    ctlWin.loadURL(base() + page);
  }
  if (dispWin && !dispWin.isDestroyed()) dispWin.loadURL(base() + '/display');
}

async function restartForUpdate() {
  if (!pendingUpdate) return;
  const r = await dialog.showMessageBox(ctlWin, {
    type: 'question', buttons: ['Mulai ulang sekarang', 'Nanti'], defaultId: 0, cancelId: 1,
    message: 'Pasang update Stage Timer sekarang?',
    detail: 'Layar panggung akan hilang ±3 detik lalu tampil lagi. Timer & rundown tetap tersimpan. Jangan lakukan saat show sedang live.',
  });
  if (r.response !== 0) return;
  restarting = true;
  await stopServer();
  try {
    await startServer();
    pendingUpdate = null;
  } catch (e) {
    dialog.showErrorBox('Stage Timer', e.message);
  }
  restarting = false;
  reloadWindows();
  buildMenu();
}

// ───────────────────────── Jendela ─────────────────────────
const webPrefs = () => ({ preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false });

function createController() {
  ctlWin = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 640, show: !TEST,
    title: 'Stage Timer', backgroundColor: '#0b0d11', webPreferences: webPrefs(),
  });
  // Controller di monitor utama
  const prim = screen.getPrimaryDisplay().workArea;
  ctlWin.setBounds({ x: prim.x + Math.max(0, (prim.width - 1440) / 2), y: prim.y + Math.max(0, (prim.height - 900) / 2), width: Math.min(1440, prim.width), height: Math.min(900, prim.height) });
  ctlWin.loadURL(base() + '/'); // Beranda: menu modul (Stage Timer, Rundown & Produksi, Backstage)
  ctlWin.on('close', e => {
    if (quitting || TEST || !dispWin) return;
    const r = dialog.showMessageBoxSync(ctlWin, {
      type: 'question', buttons: ['Tutup Stage Timer', 'Batal'], defaultId: 1, cancelId: 1,
      message: 'Tutup Stage Timer?', detail: 'Layar panggung juga akan tertutup.',
    });
    if (r !== 0) e.preventDefault();
  });
  ctlWin.on('closed', () => { ctlWin = null; app.quit(); });
}

function displayName(d, i) {
  const size = `${d.size.width}×${d.size.height}`;
  const prim = d.id === screen.getPrimaryDisplay().id;
  return `${d.label || 'Monitor ' + (i + 1)} — ${size}${prim ? ' (utama)' : ''}${d.internal ? ' · bawaan laptop' : ''}`;
}

/** Monitor untuk layar panggung: pilihan operator (bila tersambung), selain itu monitor kedua. */
function targetDisplay() {
  const all = screen.getAllDisplays();
  const prim = screen.getPrimaryDisplay();
  let d = null;
  if (cfg.displayId != null) d = all.find(x => x.id === cfg.displayId) || null;
  if (!d && cfg.displayLabel) d = all.find(x => x.label && x.label === cfg.displayLabel) || null;
  if (!d) {
    const ctlD = ctlWin && !ctlWin.isDestroyed() ? screen.getDisplayMatching(ctlWin.getBounds()) : prim;
    d = all.find(x => x.id !== ctlD.id && !x.internal) || all.find(x => x.id !== ctlD.id) || null;
  }
  return d;
}

/** force=false: hanya bila ada monitor kedua (otomatis). force=true: dari tombol / menu. */
function openDisplay(force) {
  let d = targetDisplay();
  const single = !d;
  if (single && !force) return false;
  if (dispWin && !dispWin.isDestroyed()) {
    if (!single && dispOnId === d.id) { dispWin.show(); dispWin.focus(); return true; }
    const old = dispWin; dispWin = null; old.destroy();
  }
  if (single) d = screen.getPrimaryDisplay();
  dispOnId = d.id;
  const b = d.bounds;
  const w = new BrowserWindow({
    x: single ? b.x + 60 : b.x, y: single ? b.y + 60 : b.y,
    width: single ? Math.min(1280, b.width - 120) : b.width, height: single ? Math.min(720, b.height - 120) : b.height,
    show: false, frame: single, backgroundColor: '#000000', title: 'Stage Timer — Layar panggung',
    autoHideMenuBar: true, fullscreenable: true, webPreferences: webPrefs(),
  });
  dispWin = w;
  w.loadURL(base() + '/display');
  w.once('ready-to-show', () => {
    if (TEST) return;
    w.showInactive();
    if (!single) {
      w.setBounds(b);
      w.setFullScreen(true);
    }
    if (ctlWin && !ctlWin.isDestroyed()) ctlWin.focus();
  });
  w.on('closed', () => {
    if (dispWin === w) { dispWin = null; dispOnId = null; }
    if (psb !== null && !dispWin) { powerSaveBlocker.stop(psb); psb = null; }
    buildMenu();
  });
  if (psb === null) psb = powerSaveBlocker.start('prevent-display-sleep');
  if (single && force && !TEST) notify('Monitor kedua tidak terdeteksi', 'Layar panggung dibuka sebagai jendela. Colok HDMI / monitor — layar akan pindah otomatis.');
  log(`layar panggung dibuka di ${single ? 'jendela (1 monitor)' : d.label || d.id}`);
  buildMenu();
  return true;
}

function closeDisplay() { if (dispWin && !dispWin.isDestroyed()) dispWin.close(); }

function chooseDisplay(d) {
  cfg.displayId = d.id; cfg.displayLabel = d.label || ''; saveCfg();
  openDisplay(true);
}

function watchScreens() {
  screen.on('display-added', () => {
    buildMenu();
    if (!cfg.autoDisplay) return;
    // Tunggu sistem selesai menata monitor baru, lalu buka/pindahkan layar panggung ke sana
    setTimeout(() => {
      const d = targetDisplay();
      if (d && (!dispWin || dispOnId !== d.id)) openDisplay(false);
    }, 1500);
  });
  screen.on('display-removed', (e, d) => {
    buildMenu();
    if (dispWin && dispOnId === d.id) { log('monitor layar panggung dicabut'); closeDisplay(); }
  });
  screen.on('display-metrics-changed', (e, d) => {
    if (dispWin && dispOnId === d.id && !dispWin.isFullScreen()) dispWin.setBounds(d.bounds);
  });
}

function openShare() {
  const w = new BrowserWindow({ width: 760, height: 720, title: 'Bagikan layar', backgroundColor: '#0b0d11', webPreferences: webPrefs() });
  w.loadURL(base() + '/share');
}

// ───────────────────────── Izin kamera, capture card & share layar ─────────────────────────
function isLocal(url) {
  try {
    const u = new URL(url);
    return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && String(u.port) === String(port);
  } catch (e) { return false; }
}

function setupPermissions() {
  const ses = session.defaultSession;
  const OK = ['media', 'fullscreen', 'display-capture', 'clipboard-sanitized-write', 'clipboard-read', 'window-management', 'notifications'];
  ses.setPermissionRequestHandler((wc, perm, cb, details) => {
    if (!isLocal((details && details.requestingUrl) || wc.getURL()) || !OK.includes(perm)) return cb(false);
    if (perm === 'media' && IS_MAC && (details.mediaTypes || []).includes('video')) {
      systemPreferences.askForMediaAccess('camera').then(g => {
        if (!g) notify('Izin kamera ditolak', 'Buka Pengaturan Sistem → Privasi & Keamanan → Kamera, lalu aktifkan Stage Timer.');
        cb(g);
      }, () => cb(false));
      return;
    }
    cb(true);
  });
  ses.setPermissionCheckHandler((wc, perm, origin) => isLocal(origin) && OK.includes(perm));
  ses.setDisplayMediaRequestHandler(async (req, cb) => {
    try {
      if (IS_MAC && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
        const r = await dialog.showMessageBox({
          type: 'info', buttons: ['Buka Pengaturan', 'Lanjutkan'], defaultId: 0,
          message: 'Izinkan Stage Timer merekam layar',
          detail: 'macOS: Pengaturan Sistem → Privasi & Keamanan → Rekaman Layar → aktifkan Stage Timer, lalu buka ulang aplikasi. Tanpa izin ini yang terkirim hanya wallpaper.',
        });
        if (r.response === 0) { shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'); return cb({}); }
      }
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      if (!sources.length) return cb({});
      if (sources.length === 1) return cb({ video: sources[0] });
      const names = sources.map((s, i) => s.name || 'Layar ' + (i + 1));
      const r = await dialog.showMessageBox({
        type: 'question', message: 'Bagikan layar yang mana?', detail: 'Pilih layar tempat PowerPoint / presentasi tampil.',
        buttons: names.concat('Batal'), cancelId: names.length, defaultId: 0,
      });
      cb(r.response < sources.length ? { video: sources[r.response] } : {});
    } catch (e) { log('share: ' + e.message); cb({}); }
  });
}

function setupNavigation() {
  app.on('web-contents-created', (e, wc) => {
    wc.setWindowOpenHandler(({ url }) => {
      if (isLocal(url)) {
        const u = new URL(url);
        if (u.pathname === '/display' || u.pathname === '/layar') { openDisplay(true); return { action: 'deny' }; }
        return { action: 'allow', overrideBrowserWindowOptions: { backgroundColor: '#0b0d11', autoHideMenuBar: true, webPreferences: webPrefs() } };
      }
      if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (ev, url) => {
      if (!isLocal(url)) { ev.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
    });
  });
}

// ───────────────────────── Menu ─────────────────────────
function buildMenu() {
  const all = screen.getAllDisplays();
  const cur = targetDisplay();
  const tpl = [];
  if (IS_MAC) tpl.push({ role: 'appMenu', label: 'Stage Timer' });
  else tpl.push({ label: 'File', submenu: [{ label: 'Keluar', role: 'quit' }] });
  tpl.push({ role: 'editMenu', label: 'Edit' });
  tpl.push({
    label: 'Layar panggung',
    submenu: [
      { label: dispWin ? 'Tampilkan layar panggung' : 'Buka layar panggung', accelerator: 'CmdOrCtrl+Shift+D', click: () => openDisplay(true) },
      { label: 'Tutup layar panggung', enabled: !!dispWin, click: closeDisplay },
      { label: 'Layar penuh / jendela', enabled: !!dispWin, accelerator: IS_MAC ? 'Ctrl+Cmd+F' : 'F11', click: () => dispWin && dispWin.setFullScreen(!dispWin.isFullScreen()) },
      { type: 'separator' },
      { label: 'Tampil di monitor:', enabled: false },
      ...all.map((d, i) => ({
        label: displayName(d, i), type: 'radio', checked: !!cur && cur.id === d.id, click: () => chooseDisplay(d),
      })),
      { type: 'separator' },
      {
        label: 'Buka otomatis di monitor kedua', type: 'checkbox', checked: cfg.autoDisplay,
        click: it => { cfg.autoDisplay = it.checked; saveCfg(); },
      },
    ],
  });
  tpl.push({
    label: 'Bagikan layar',
    submenu: [{ label: 'Bagikan layar laptop ini…', click: openShare }],
  });
  tpl.push({
    label: 'Tampilan',
    submenu: [
      { role: 'reload', label: 'Muat ulang' },
      { role: 'resetZoom', label: 'Ukuran normal' }, { role: 'zoomIn', label: 'Perbesar' }, { role: 'zoomOut', label: 'Perkecil' },
      { type: 'separator' }, { role: 'toggleDevTools', label: 'Alat pengembang' },
    ],
  });
  const help = [];
  if (pendingUpdate) help.push({ label: '⬆︎ Mulai ulang untuk update', click: restartForUpdate }, { type: 'separator' });
  if (shellUpdate) help.push({ label: `Unduh aplikasi versi ${shellUpdate.version}…`, click: downloadShell }, { type: 'separator' });
  help.push(
    { label: 'Cek update sekarang', click: () => checkUpdate(true) },
    { label: 'Buka versi online', click: () => shell.openExternal(ONLINE) },
    { label: 'Buka folder data & log', click: () => shell.openPath(USER) },
    { type: 'separator' },
    { label: `Aplikasi ${app.getVersion()} · isi ${content ? fmtBuild(content.build) : '—'}`, enabled: false },
    { label: `Port ${port || '—'} · QLab OSC ${cfg.oscPort}`, enabled: false },
  );
  tpl.push({ label: 'Bantuan', role: 'help', submenu: help });
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

function fmtBuild(b) {
  if (!b) return 'bawaan';
  const d = new Date(b);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

let lastNotif = null; // simpan referensi supaya klik notifikasi tetap tertangkap
function notify(title, body, onClick) {
  if (TEST) { log(`notif: ${title} — ${body}`); return; }
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent: !onClick });
    if (onClick) n.on('click', onClick);
    n.show();
    lastNotif = n;
  } catch (e) { /* abaikan */ }
}

/** Installer yang cocok untuk komputer ini (Mac Apple Silicon / Intel, Windows) — langsung diunduh di browser. */
function shellDownloadUrl(sh) {
  const key = (IS_MAC ? 'mac' : 'win') + '-' + (process.arch === 'arm64' ? 'arm64' : 'x64');
  const u = (sh.assets && sh.assets[key]) || sh.url || '';
  return /^https:\/\/github\.com\/senasigit\/matador-stage-timer(-downloads)?\//.test(u) ? u : 'https://github.com/senasigit/matador-stage-timer-downloads/releases/latest';
}
function downloadShell() {
  if (!shellUpdate) return;
  shell.openExternal(shellDownloadUrl(shellUpdate));
  dialog.showMessageBox(ctlWin, {
    type: 'info', message: 'Installer Stage Timer ' + shellUpdate.version + ' sedang diunduh di browser',
    detail: IS_MAC
      ? 'Setelah selesai: tutup Stage Timer, buka file .dmg, seret Stage Timer ke Applications (ganti yang lama). Rundown & pengaturan tetap tersimpan.'
      : 'Setelah selesai: tutup Stage Timer, jalankan file .exe. Rundown & pengaturan tetap tersimpan.',
  });
}

async function checkUpdate(manual) {
  try {
    const r = await updater.check(content, app.getVersion());
    if (manual && !r) dialog.showMessageBox(ctlWin, { type: 'info', message: pendingUpdate ? 'Update sudah siap — pilih Bantuan → Mulai ulang untuk update.' : 'Stage Timer sudah versi terbaru.' });
    return r;
  } catch (e) {
    log('cek update: ' + e.message);
    if (manual) dialog.showMessageBox(ctlWin, { type: 'warning', message: 'Tidak bisa cek update', detail: e.message });
    return null;
  }
}

// ───────────────────────── Mulai ─────────────────────────
ipcMain.handle('st:openDisplay', () => openDisplay(true));
ipcMain.handle('st:closeDisplay', () => closeDisplay());
ipcMain.handle('st:info', () => ({
  version: app.getVersion(), build: content && content.build, port,
  displays: screen.getAllDisplays().map((d, i) => ({ id: d.id, name: displayName(d, i) })),
  display: dispWin ? dispOnId : null,
}));

app.on('second-instance', () => { if (ctlWin) { if (ctlWin.isMinimized()) ctlWin.restore(); ctlWin.focus(); } });
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', e => {
  if (server) { e.preventDefault(); stopServer().then(() => app.quit()); }
});
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  setupNavigation();
  try {
    await startServer();
  } catch (e) {
    dialog.showErrorBox('Stage Timer', e.message);
    app.quit();
    return;
  }
  setupPermissions();
  createController();
  watchScreens();
  if (cfg.autoDisplay || TEST) openDisplay(TEST);
  buildMenu();
  setTimeout(() => checkUpdate(false), TEST ? 1500 : 15000);
  setInterval(() => checkUpdate(false), 30 * 60 * 1000);
  if (TEST) runSelfTest();
});

// Uji otomatis tanpa menampilkan jendela (ST_DESKTOP_TEST=1)
async function runSelfTest() {
  const out = process.env.ST_DESKTOP_TEST_OUT;
  const res = {};
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  try {
    await sleep(4000);
    res.port = port;
    res.content = content;
    res.status = await (await fetch(base() + '/api/app/status')).json();
    res.ctlUrl = ctlWin.webContents.getURL();
    res.ctlStApp = await ctlWin.webContents.executeJavaScript('!!(window.stApp && window.stApp.isApp)');
    res.ctlLogin = await ctlWin.webContents.executeJavaScript('!!document.getElementById("st-login-go")');
    res.dispUrl = dispWin && dispWin.webContents.getURL();
    res.dispHint = dispWin && await dispWin.webContents.executeJavaScript('document.getElementById("hint").className');
    res.info = await ctlWin.webContents.executeJavaScript('window.stApp.info()');
    // Tombol "Buka layar" di controller memakai aplikasi
    closeDisplay(); await sleep(500);
    await ctlWin.webContents.executeJavaScript('window.stApp.openDisplay()');
    await sleep(800);
    res.reopened = !!dispWin;
    // window.open ke situs luar tidak membuka jendela di aplikasi
    const before = BrowserWindow.getAllWindows().length;
    await ctlWin.webContents.executeJavaScript('window.open("https://example.com/","_blank"); true').catch(() => {});
    await sleep(500);
    res.externalBlocked = BrowserWindow.getAllWindows().length === before;
    for (let i = 0; i < 20 && !pendingUpdate; i++) await sleep(500);
    res.pendingUpdate = pendingUpdate;
    if (pendingUpdate && process.env.ST_DESKTOP_TEST_APPLY === '1') {
      restarting = true; await stopServer(); await startServer(); restarting = false; reloadWindows();
      await sleep(2500);
      res.afterUpdate = { content, title: await ctlWin.webContents.executeJavaScript('document.title') };
    }
  } catch (e) { res.error = e.stack || e.message; }
  if (out) fs.writeFileSync(out, JSON.stringify(res, null, 2));
  quitting = true;
  app.quit();
}
