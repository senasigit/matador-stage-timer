/*!
 * Stage Timer — Controller FOH (time keeper & show director).
 */
(function () {
  'use strict';

  const C = window.STCore;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name, fill) => `<svg class="ic${fill ? ' fill' : ''}"><use href="#i-${name}"/></svg>`;
  // Lewat STShow (ctl-show.js) supaya perubahan bisa dibatalkan dengan Ctrl/⌘+Z
  const act = (a, p) => (window.STShow ? STShow.act(a, p) : ST.send(a, p));
  const fmt = s => C.formatDur(s, s >= 3600);

  let S = null;
  let info = null;
  let lastSched = 0;
  let msgColor = 'white';
  let draggingBright = false;
  let selectedIp = '';

  ST.from = 'FOH';
  ST.connect('controller');

  function loadInfo() {
    return ST.ready.then(mode => {
      if (mode === 'cloud') return { cloud: true, ips: [], port: '', oscPort: '', pin: false, converter: '' };
      return fetch('/api/info', { cache: 'no-store', headers: ST.pinHeader() }).then(r => r.json());
    }).then(j => {
      info = j;
      renderInfoBits();
      return j;
    }).catch(() => null);
  }
  loadInfo();

  let everOk = false, isOk = false;
  function renderOffBar() {
    const bar = $('offBar');
    bar.hidden = isOk;
    if (isOk) return;
    $('offText').textContent = ST.mode === 'cloud'
      ? (everOk ? 'Sinyal internet putus — timer di layar tetap berjalan. Perubahan dari sini dikirim otomatis saat sinyal kembali.'
        : 'Belum tersambung ke internet — menampilkan salinan terakhir di perangkat ini. Menunggu sinyal…')
      : 'Terputus dari server lokal — cek Wi-Fi / kabel LAN ke laptop FOH. Menyambung ulang…';
  }
  ST.ready.then(() => ST.onStatus(ok => {
    isOk = !!ok;
    if (ok) everOk = true;
    const c = $('conn');
    c.querySelector('.dot').className = 'dot' + (ok ? ' ok' : '');
    c.querySelector('span').textContent = ok ? 'Terhubung' : (ST.mode === 'cloud' ? 'Offline — menunggu sinyal…' : 'Terputus — menyambung ulang…');
    if (ok || everOk) renderOffBar();
  }));
  setTimeout(() => { if (!isOk) renderOffBar(); }, 5000);

  // ───────── Aplikasi desktop: versi installer baru → tombol unduh langsung ─────────
  const REPO_DL = 'https://github.com/senasigit/matador-stage-timer-downloads/';
  function newerVer(a, b) {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
    return false;
  }
  async function cpuArch() {
    if (window.stApp.arch) return window.stApp.arch === 'arm64' ? 'arm64' : 'x64';
    try {
      const h = await navigator.userAgentData.getHighEntropyValues(['architecture']);
      return h.architecture === 'arm' ? 'arm64' : 'x64';
    } catch (e) { return 'x64'; }
  }
  async function checkAppUpdate() {
    if (!window.stApp || !window.stApp.info) return;
    try {
      const info = await window.stApp.info();
      const online = (ST.app && ST.app.online) || 'https://matador-stage-timer.web.app';
      const raw = await fetch(online + '/app/manifest.json', { cache: 'no-store' }).then(r => r.json());
      const sh = (JSON.parse(raw.body) || {}).shell;
      if (!sh || !sh.version || !newerVer(sh.version, info.version)) return;
      if (sessionStorage.getItem('st_upd_later') === sh.version) return;
      const key = (window.stApp.platform === 'darwin' ? 'mac' : 'win') + '-' + await cpuArch();
      let url = (sh.assets && sh.assets[key]) || sh.url || '';
      if (url.indexOf(REPO_DL) !== 0) url = REPO_DL + 'releases/latest';
      const kind = key === 'mac-arm64' ? 'Mac Apple Silicon' : key === 'mac-x64' ? 'Mac Intel' : 'Windows';
      $('updText').textContent = `Versi baru aplikasi Stage Timer ${sh.version} tersedia (sekarang ${info.version}).`;
      $('updGo').textContent = 'Unduh ' + kind;
      $('updGo').onclick = () => {
        window.open(url, '_blank');
        ST.toast('Installer diunduh di browser. Tutup Stage Timer, lalu pasang versi baru.');
      };
      $('updLater').onclick = () => { sessionStorage.setItem('st_upd_later', sh.version); $('updBar').hidden = true; };
      $('updBar').hidden = false;
    } catch (e) { /* offline / belum ada manifest */ }
  }
  ST.ready.then(() => { setTimeout(checkAppUpdate, 3000); setInterval(checkAppUpdate, 30 * 60 * 1000); });

  ST.on(s => {
    S = s;
    render();
    tick();
  });

  // ───────── Preview layar (iframe 1920×1080 diperkecil) ─────────
  const pv = $('preview');
  const ifr = pv.querySelector('iframe');
  function scalePreview() { ifr.style.transform = 'scale(' + (pv.clientWidth / 1920) + ')'; }
  window.addEventListener('resize', scalePreview);
  if (window.ResizeObserver) new ResizeObserver(scalePreview).observe(pv);
  scalePreview();

  ST.ready.then(mode => {
    if (mode === 'cloud' && (!ST.room.id || !ST.room.key)) { location.replace('/'); return; }
    ifr.src = ST.link('/display', false, '?preview=1');
    $('openDisplay').href = ST.link('/display', false);
    $('btnShow').href = ST.link('/produksi', true);
    $('homeLink').href = ST.link('/', true);
    $('openDisplay').addEventListener('click', openStage);
    if (mode === 'cloud') $('fileIn').setAttribute('accept', '.pdf,.png,.jpg,.jpeg,.webp,.gif,.txt');
  });

  // ───────── Render saat state berubah ─────────
  function render() {
    const d = S.display;
    $('hdrBrand').textContent = d.brand || 'STAGE TIMER';
    document.title = 'Controller FOH · ' + (d.brand || 'Stage Timer');
    setCount('cntDisplay', S.clients.display, 'layar');
    setCount('cntRemote', S.clients.remote, 'HP');
    renderRows();
    renderMessage();
    renderScreen();
    renderDocs();
    renderVideo();
    renderTabDots();
    if ($('dlgStyle').open) fillStyle();
    if ($('dlgSettings').open) renderSync();
    renderCloudChip();
    const cSig = S.cloudSync ? [S.cloudSync.status, S.cloudSync.links && S.cloudSync.links.hp].join('|') : '';
    if (cSig !== lastConnSig) { lastConnSig = cSig; if ($('dlgConnect').open) renderConnect(); }
  }
  let lastConnSig = '';

  function setCount(id, n, label) {
    const el = $(id);
    el.querySelector('b').textContent = n;
    el.classList.toggle('has', n > 0);
    el.title = n + ' ' + label + ' terhubung';
  }

  // ───────── Rundown ─────────
  let rowsKey = '';
  function modeText(t) {
    if (t.mode === 'down') return 'Hitung mundur';
    if (t.mode === 'up') return t.duration ? 'Hitung maju · batas ' + fmt(t.duration) : 'Hitung maju';
    return 'Sampai pukul ' + (t.target || '--:--');
  }
  function durLabel(t) {
    if (t.mode === 'tod') return '→ ' + (t.target || '--:--');
    if (t.mode === 'up') return t.duration ? '↑ ' + fmt(t.duration) : '↑ 00:00';
    return fmt(t.duration);
  }
  let rowsActive = null;
  // Timer aktif selalu terlihat — hanya daftar timer yang di-scroll, bukan seluruh jendela
  function keepActiveVisible(ol) {
    const r = ol.querySelector('.row.active');
    if (!r) return;
    const top = r.offsetTop, bot = top + r.offsetHeight; // .rows = offsetParent (position: relative)
    if (top < ol.scrollTop + 4) ol.scrollTop = Math.max(0, top - 6);
    else if (bot > ol.scrollTop + ol.clientHeight - 4) ol.scrollTop = bot - ol.clientHeight + 6;
  }
  // Ukuran daftar / baris aktif bisa berubah setelah layout (jendela diubah, jam rencana muncul):
  // pastikan timer aktif tetap terlihat penuh, tanpa melawan scroll manual operator.
  let rowsRO = null, rowsROFor = null;
  function watchRows(ol) {
    if (!window.ResizeObserver) return;
    if (!rowsRO) rowsRO = new ResizeObserver(() => { const o = $('rows'); if (o) keepActiveVisible(o); });
    const r = ol.querySelector('.row.active');
    if (rowsROFor === r) return;
    rowsRO.disconnect(); rowsRO.observe(ol); if (r) rowsRO.observe(r); rowsROFor = r;
  }
  function renderRows() {
    const plan = S.plan || {};
    const key = JSON.stringify([S.rundown, S.currentId, S.timer.running, plan.start, plan.locked]);
    if (key === rowsKey) return;
    rowsKey = key;
    const ol = $('rows');
    const keepTop = ol.scrollTop; // isi ditulis ulang: jangan lompat ke atas
    if (!S.rundown.length) {
      ol.innerHTML = '<li class="empty">Belum ada timer.<br>Klik <b>Tambah timer</b> untuk membuat rundown.</li>';
    } else {
      const at = window.STShow ? STShow.plannedTimes(S.rundown, plan) : [];
      ol.innerHTML = S.rundown.map((t, i) => {
        const active = t.id === S.currentId;
        const running = active && S.timer.running;
        const sub = [t.speaker, t.pic && 'PIC ' + t.pic, modeText(t)].filter(Boolean).join(' · ');
        const clk = at[i] != null ? `<b class="rclk${t.start ? ' fix' : ''}" title="${t.start ? 'Jam mulai rencana' : 'Perkiraan dari jam mulai show'}">${STShow.hm(at[i])}</b>` : '';
        const exp = at[i] != null ? `<b class="rexp" data-i="${i}"></b>` : '';
        const note = t.notes ? `<svg class="ic rnote" aria-label="Ada catatan"><use href="#i-doc"/></svg>` : '';
        return `<li class="row${active ? ' active' : ''}${running ? ' running' : ''}" data-id="${esc(t.id)}"${t.notes ? ` title="${esc(t.notes)}"` : ''}>
          <span class="num">${i + 1}</span>
          <div class="ri"><div class="rt">${esc(t.title)}</div><div class="rs">${clk}${exp}${note}${esc(sub)}</div></div>
          <span class="rd"${active ? ' id="activeDur"' : ''}>${durLabel(t)}</span>
          <div class="ra">
            <button class="ib go${running ? ' pausing' : ''}" data-row="go" title="${running ? 'Jeda' : (active ? 'Mulai' : 'Mulai timer ini dari awal')}" aria-label="${running ? 'Jeda' : 'Mulai'}">${icon(running ? 'pause' : 'play', true)}</button>
            <button class="ib" data-row="edit" title="Edit" aria-label="Edit">${icon('edit')}</button>
            <span class="mv"><button class="ib" data-row="up" title="Pindah ke atas" aria-label="Pindah ke atas">${icon('up')}</button><button class="ib" data-row="down" title="Pindah ke bawah" aria-label="Pindah ke bawah">${icon('down')}</button></span>
          </div>
        </li>`;
      }).join('');
    }
    ol.scrollTop = keepTop;
    lastSched = 0; // isi ulang jam perkiraan
    if (S.currentId !== rowsActive) { rowsActive = S.currentId; keepActiveVisible(ol); watchRows(ol); }
    const total = S.rundown.reduce((a, t) => a + (t.mode === 'tod' ? 0 : t.duration), 0);
    $('rundownFoot').innerHTML = `<span>${S.rundown.length} timer${plan.locked ? ' · <b class="lockd">terkunci</b>' : ''}</span><span>Total durasi <b>${C.formatDur(total, total >= 3600)}</b></span>`;
  }

  $('rows').addEventListener('click', e => {
    const li = e.target.closest('.row');
    if (!li) return;
    const id = li.dataset.id;
    const b = e.target.closest('[data-row]');
    if (!b) {
      if (id === S.currentId) return;
      const t = S.rundown.find(x => x.id === id);
      if (S.timer.running && !confirm(`Timer sedang berjalan.\nPindah ke "${t ? t.title : ''}"? (timer sekarang akan berhenti)`)) return;
      act('load', { id });
      return;
    }
    const k = b.dataset.row;
    if (k === 'go') act(id === S.currentId ? 'toggle' : 'go', id === S.currentId ? {} : { id });
    else if (S.plan && S.plan.locked) ST.toast('Show terkunci — buka kunci (ikon gembok) untuk mengubah rundown', 'err');
    else if (k === 'edit') openTimer(id);
    else act('timer_move', { id, dir: k === 'up' ? -1 : 1 });
    b.blur();
  });
  $('rows').addEventListener('dblclick', e => {
    const li = e.target.closest('.row');
    if (li && !e.target.closest('[data-row]') && !(S.plan && S.plan.locked)) openTimer(li.dataset.id);
  });

  // ───────── Transport ─────────
  document.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => {
    const a = b.dataset.act;
    if (a === 'add' || a === 'sub') act(a, { seconds: +b.dataset.sec });
    else act(a);
  }));

  // Lepas fokus tombol setelah diklik, supaya Spasi tidak "menekan" tombol itu lagi.
  document.addEventListener('mouseup', e => {
    const b = e.target.closest('button, .btn');
    if (b && !b.closest('dialog')) setTimeout(() => b.blur(), 0);
  });

  // ───────── Pesan ─────────
  const msgText = $('msgText');
  function showMsg(text) {
    const t = (text != null ? text : msgText.value).trim();
    if (!t) { ST.toast('Ketik pesan dulu', 'err'); msgText.focus(); return; }
    act('message', { text: t, color: msgColor, blink: $('msgBlink').checked });
  }
  $('msgShow').addEventListener('click', () => showMsg());
  $('msgHide').addEventListener('click', () => act('message_hide'));
  msgText.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); showMsg(); }
    else if (e.key === 'Escape') msgText.blur();
  });
  $('msgColors').addEventListener('click', e => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    msgColor = b.dataset.color;
    $('msgColors').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    if (S && S.message.visible) act('message', { color: msgColor });
  });
  $('msgBlink').addEventListener('change', e => { if (S && S.message.visible) act('message', { blink: e.target.checked }); });
  $('presets').addEventListener('click', e => {
    const b = e.target.closest('[data-preset]');
    if (!b) return;
    const p = S.presets[+b.dataset.preset];
    if (S.message.visible && S.message.text === p) { act('message_hide'); return; }
    msgText.value = p;
    showMsg(p);
  });

  let presetsKey = '';
  function renderMessage() {
    const m = S.message;
    const st = $('msgStatus');
    const live = m.visible && m.text;
    if (live) {
      st.textContent = 'TAMPIL: “' + m.text + '”' + (m.from && m.from !== 'FOH' ? '  · dari ' + m.from : '');
      st.className = 'msg-status live';
    } else {
      st.textContent = 'Tidak tampil';
      st.className = 'msg-status';
    }
    const key = JSON.stringify([S.presets, live ? m.text : '']);
    if (key !== presetsKey) {
      presetsKey = key;
      $('presets').innerHTML = S.presets.map((p, i) =>
        `<button class="chip${live && m.text === p ? ' live' : ''}" data-preset="${i}" title="${live && m.text === p ? 'Klik untuk sembunyikan' : 'Klik untuk langsung tampil'}">${esc(p)}</button>`).join('');
    }
  }

  // ───────── Pengaturan layar ─────────
  $('segTheme').addEventListener('click', e => {
    const b = e.target.closest('[data-v]');
    if (b) act('theme', { value: b.dataset.v });
  });
  let brightTimer = null;
  const bright = $('bright');
  bright.addEventListener('input', () => {
    draggingBright = true;
    $('brightVal').textContent = bright.value + '%';
    if (!brightTimer) brightTimer = setTimeout(() => { brightTimer = null; act('brightness', { value: +bright.value }); }, 120);
  });
  bright.addEventListener('change', () => {
    draggingBright = false;
    clearTimeout(brightTimer);
    brightTimer = null;
    act('brightness', { value: +bright.value });
  });
  $('tFlash').addEventListener('click', () => act('flash', { count: 6 }));
  $('tBlackout').addEventListener('click', () => act('blackout'));
  $('tOnAir').addEventListener('click', () => act('onair'));
  $('tClock').addEventListener('click', () => act('view'));
  $('tMsgOnly').addEventListener('click', () => act('view', { value: 'message_toggle' }));
  document.querySelectorAll('[data-disp]').forEach(cb => cb.addEventListener('change', () => act('display', { [cb.dataset.disp]: cb.checked })));

  function renderScreen() {
    const d = S.display;
    $('segTheme').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === d.theme));
    if (!draggingBright) { bright.value = d.brightness; $('brightVal').textContent = d.brightness + '%'; }
    $('tBlackout').classList.toggle('on', !!d.blackout);
    $('tOnAir').classList.toggle('on', !!d.onAir);
    $('tClock').classList.toggle('on', d.view === 'clock');
    $('tMsgOnly').classList.toggle('on', d.view === 'message');
    document.querySelectorAll('[data-disp]').forEach(cb => { cb.checked = !!d[cb.dataset.disp]; });
  }

  // ───────── Dokumen & presentasi ─────────
  const metaAsked = {};
  let thumbKey = '';

  function ftype(d) {
    if (d.kind === 'text') return ['txt', 'LIRIK'];
    const name = d.name || '';
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (['ppt', 'pptx', 'pps', 'ppsx', 'key', 'odp'].includes(ext)) return ['ppt', 'PPT'];
    if (['doc', 'docx', 'rtf', 'odt', 'pages'].includes(ext)) return ['doc', 'DOC'];
    if (['xls', 'xlsx', 'ods', 'numbers'].includes(ext)) return ['xls', 'XLS'];
    if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) return ['img', 'IMG'];
    return ['pdf', 'PDF'];
  }
  function sizeText(b) { return b >= 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }

  function renderDocs() {
    const list = S.docs || [];
    const m = S.media || {};
    const cur = list.find(d => d.id === m.docId);

    $('docList').innerHTML = list.map(d => {
      const [cls, label] = ftype(d);
      const active = cur && cur.id === d.id;
      const onair = active && m.visible;
      let meta;
      if (d.status === 'converting') meta = '<div class="dm busy">Mengonversi ke PDF…</div>';
      else if (d.status === 'error') meta = `<div class="dm err">${esc(d.error || 'Gagal diproses')}</div>`;
      else if (d.kind === 'text') meta = `<div class="dm">Lirik · ${d.pages} slide</div>`;
      else meta = `<div class="dm">${d.kind === 'image' ? 'Gambar' : (d.pages ? d.pages + ' halaman' : 'PDF')} · ${sizeText(d.size)}</div>`;
      const showBtn = d.status === 'ready'
        ? (onair ? '<button class="btn sm on red" data-d="hide">Di layar</button>' : '<button class="btn sm" data-d="show">Tampilkan</button>')
        : '';
      return `<li class="doc-item${active ? ' active' : ''}${onair ? ' onair' : ''}" data-id="${esc(d.id)}" title="Klik untuk memilih">
        <span class="ftype ${cls}">${label}</span>
        <div><div class="dn">${esc(d.name)}</div>${meta}</div>
        <div class="da">${showBtn}${d.kind === 'text' ? `<button class="ib" data-d="edit" title="Edit lirik" aria-label="Edit lirik">${icon('edit')}</button>` : ''}<button class="ib" data-d="del" title="Hapus dari daftar" aria-label="Hapus">${icon('trash')}</button></div>
      </li>`;
    }).join('');

    // Hitung jumlah halaman PDF sekali (dibaca di browser dengan PDF.js).
    list.forEach(d => {
      if (d.status === 'ready' && d.kind === 'pdf' && !d.pages && !metaAsked[d.id] && window.STDoc) {
        metaAsked[d.id] = true;
        ST.docUrl(d).then(url => STDoc.pageCount(url)).then(n => ST.send('doc_meta', { id: d.id, pages: n }, { silent: true }), () => { metaAsked[d.id] = false; });
      }
    });

    // Jumlah file & memori terpakai
    const bytes = list.reduce((a, d) => a + (d.kind === 'text' ? (d.text || '').length : (d.size || 0)), 0);
    $('docFoot').hidden = !list.length;
    $('docUsage').textContent = list.length ? `${list.length} item · ${sizeText(bytes)} terpakai` : '';

    const panel = $('docLive');
    panel.hidden = !cur;
    if (!cur) { thumbKey = ''; return; }
    $('docName').textContent = cur.name;
    $('docLiveTag').textContent = m.visible ? 'DI LAYAR' : 'TIDAK DI LAYAR';
    $('docLiveTag').classList.toggle('on', !!m.visible);
    $('docPage').textContent = cur.kind === 'image' ? 1 : m.page;
    $('docPages').textContent = cur.pages || '?';
    const tg = $('docToggle');
    tg.classList.toggle('on', !!m.visible);
    tg.querySelector('span').textContent = m.visible ? 'Kembali ke timer' : 'Tampilkan di layar';
    $('docPip').checked = m.pip !== false;
    renderThumbs(cur, m.page);
  }

  function drawThumb(box, doc, page) {
    const tok = (box._tok = (box._tok || 0) + 1);
    ST.docUrl(doc).then(url => {
      if (box._tok !== tok) return null;
      if (doc.kind === 'image') { box.innerHTML = `<img src="${esc(url)}" alt="">`; return null; }
      const c = document.createElement('canvas');
      return STDoc.render(url, page, c, box.clientWidth || 240, box.clientHeight || 135, 2).then(() => {
        if (box._tok !== tok) return;
        box.innerHTML = '';
        box.appendChild(c);
      });
    }).catch(() => { if (box._tok === tok) box.innerHTML = '<span>Gagal memuat</span>'; });
  }

  function renderThumbs(doc, page) {
    const key = [doc.id, page, doc.pages, doc.kind === 'text' ? doc.text : ''].join(':');
    if (key === thumbKey) return;
    thumbKey = key;
    if (doc.status !== 'ready') return;
    if (doc.kind === 'text') {
      const secs = STEngine.lyricSections(doc.text || '');
      $('thCur').innerHTML = `<div class="lyrthumb">${esc(secs[page - 1] || '')}</div>`;
      $('thNext').innerHTML = page < secs.length ? `<div class="lyrthumb">${esc(secs[page])}</div>` : '<span>Slide terakhir</span>';
      return;
    }
    drawThumb($('thCur'), doc, page);
    if (doc.kind === 'image') $('thNext').innerHTML = '<span>—</span>';
    else if (doc.pages && page >= doc.pages) $('thNext').innerHTML = '<span>Halaman terakhir</span>';
    else drawThumb($('thNext'), doc, page + 1);
  }

  document.querySelectorAll('[data-doc]').forEach(b => b.addEventListener('click', () => act(b.dataset.doc)));
  $('docToggle').addEventListener('click', () => act('doc_toggle'));
  $('docPip').addEventListener('change', e => act('doc_pip', { on: e.target.checked }));
  $('docList').addEventListener('click', e => {
    const li = e.target.closest('.doc-item');
    if (!li) return;
    const id = li.dataset.id;
    const b = e.target.closest('[data-d]');
    const doc = S.docs.find(d => d.id === id);
    if (!b) { if (doc && doc.status === 'ready') act('doc_select', { id }); return; }
    if (b.dataset.d === 'show') act('doc_show', { id });
    else if (b.dataset.d === 'hide') act('doc_hide');
    else if (b.dataset.d === 'edit') openLyric(doc);
    else if (b.dataset.d === 'del' && confirm(`Hapus "${doc ? doc.name : 'dokumen'}" dari daftar?${doc && doc.kind !== 'text' ? ' File-nya juga dihapus dari penyimpanan.' : ''}`)) act('doc_delete', { id });
  });
  $('btnDocClear').addEventListener('click', () => {
    const n = (S.docs || []).length;
    if (n && confirm(`Hapus SEMUA ${n} dokumen, gambar & lirik dari daftar?\nFile-nya juga dihapus dari penyimpanan supaya memori lega.`)) {
      act('doc_clear').then(r => { if (r && r.ok) ST.toast('Daftar dokumen dikosongkan'); });
    }
  });

  // ───────── Lirik lagu ─────────
  const formL = $('formLyric');
  let lyricId = null;
  function lyricInfo() {
    const n = STEngine.lyricSections(formL.elements.text.value).length;
    $('lyrInfo').textContent = n ? `${n} slide — tiap slide tampil satu per satu di layar (Page Down / clicker untuk lanjut)` : '';
  }
  function openLyric(doc, preset) {
    lyricId = doc ? doc.id : null;
    $('dlgLyricTitle').textContent = doc ? 'Edit lirik' : 'Lirik baru';
    formL.elements.name.value = doc ? doc.name : (preset && preset.name) || '';
    formL.elements.text.value = doc ? (doc.text || '') : (preset && preset.text) || '';
    lyricInfo();
    $('dlgLyric').showModal();
    (doc || preset ? formL.elements.text : formL.elements.name).focus();
  }
  $('btnLyric').addEventListener('click', () => openLyric(null));
  formL.elements.text.addEventListener('input', lyricInfo);
  formL.addEventListener('submit', e => {
    e.preventDefault();
    const show = e.submitter && e.submitter.value === 'show';
    act('lyric_save', { id: lyricId || undefined, name: formL.elements.name.value, text: formL.elements.text.value }).then(r => {
      if (!r || !r.ok) return;
      $('dlgLyric').close();
      const id = (r.data && r.data.id) || lyricId;
      if (show && id) act('doc_show', { id });
      else ST.toast('Lirik disimpan');
    });
  });
  function readText(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('File tidak bisa dibaca'));
      fr.readAsText(file);
    });
  }
  const baseName = n => n.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
  $('lyrFile').addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    readText(f).then(t => {
      formL.elements.text.value = t.replace(/\r\n?/g, '\n');
      if (!formL.elements.name.value.trim()) formL.elements.name.value = baseName(f.name);
      lyricInfo();
    }, err => ST.toast(err.message, 'err'));
  });
  function importLyric(file) {
    if (file.size > 200 * 1024) { ST.toast(`${file.name} terlalu besar untuk lirik (maks 200 KB)`, 'err'); return Promise.resolve(); }
    return readText(file).then(t => act('lyric_save', { name: baseName(file.name), text: t })).then(r => {
      if (r && r.ok) ST.toast('Lirik ditambahkan: ' + baseName(file.name));
    }, err => ST.toast(err.message, 'err'));
  }

  // Upload (tombol & tarik-lepas)
  const MAX = 300 * 1024 * 1024;
  let uploading = Promise.resolve();
  function uploadFiles(files) {
    files.forEach(f => { uploading = uploading.then(() => uploadOne(f)); });
  }
  function uploadOne(file) {
    if (/\.txt$/i.test(file.name) || file.type === 'text/plain') return importLyric(file);
    if (ST.mode === 'cloud') return uploadCloud(file);
    if (file.size > MAX) { ST.toast(`${file.name} terlalu besar (maks 300 MB)`, 'err'); return Promise.resolve(); }
    return new Promise(resolve => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload?name=' + encodeURIComponent(file.name));
      const ph = ST.pinHeader();
      Object.keys(ph).forEach(k => xhr.setRequestHeader(k, ph[k]));
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      $('upl').hidden = false;
      $('uplBar').style.width = '0';
      $('uplText').textContent = file.name;
      xhr.upload.onprogress = e => {
        if (!e.lengthComputable) return;
        const pct = Math.round(e.loaded / e.total * 100);
        $('uplBar').style.width = pct + '%';
        $('uplText').textContent = `${file.name} — ${pct}%`;
      };
      xhr.onload = () => {
        $('upl').hidden = true;
        let j = {};
        try { j = JSON.parse(xhr.responseText); } catch (e) { /* abaikan */ }
        if (xhr.status === 401 && ST.askPin()) { uploadOne(file).then(resolve); return; }
        if (j.ok) ST.toast('Upload selesai: ' + file.name);
        else ST.toast(j.error || 'Upload gagal', 'err');
        resolve();
      };
      xhr.onerror = () => { $('upl').hidden = true; ST.toast('Upload gagal — koneksi terputus', 'err'); resolve(); };
      xhr.send(file);
    });
  }
  function uploadCloud(file) {
    $('upl').hidden = false;
    $('uplBar').style.width = '0';
    $('uplText').textContent = file.name;
    return ST.uploadCloud(file, f => {
      const pct = Math.round(f * 100);
      $('uplBar').style.width = pct + '%';
      $('uplText').textContent = `${file.name} — ${pct}%`;
    }).then(r => {
      $('upl').hidden = true;
      if (r.ok) ST.toast('Upload selesai: ' + file.name);
      else ST.toast(r.error || 'Upload gagal', 'err');
    });
  }
  $('fileIn').addEventListener('change', e => { uploadFiles(Array.from(e.target.files)); e.target.value = ''; });
  let dragDepth = 0;
  window.addEventListener('dragenter', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const files = e.dataTransfer ? Array.from(e.dataTransfer.files) : [];
    if (files.length) uploadFiles(files);
  });

  // ───────── Loop tampilan operator ─────────
  const lastText = {};
  function setText(id, v) { if (lastText[id] !== v) { lastText[id] = v; $(id).textContent = v; } }

  function tick() {
    if (!S) return;
    const now = ST.now();
    const tz = ST.tz();
    const d = S.display;
    const off = C.clockOffset(S);
    setText('hdrClock', C.formatClock(now + off, tz, d.hour12, true));
    setText('hdrTz', C.tzLabel(tz));

    const v = C.computeView(S, now, tz);
    const t = v.timer;
    setText('nowTitle', t ? t.title : 'Belum ada timer');
    setText('nowSpeaker', t ? [t.speaker, t.pic && 'PIC ' + t.pic].filter(Boolean).join(' · ') : '');
    const notes = t && t.notes ? t.notes : '';
    if (lastText.nowNotes !== notes) { setText('nowNotes', notes); $('nowNotes').hidden = !notes; }
    setText('nowPos', t ? `Timer ${v.index + 1} / ${v.count}` : '');
    setText('nowTime', v.text);
    $('nowTime').className = 'now-time ph-' + v.phase;
    const bar = $('nowBar');
    bar.style.width = v.progress == null ? (v.live ? '100%' : '0') : (v.progress * 100).toFixed(1) + '%';
    bar.className = 'ph-' + v.phase;

    let badge = 'SIAP', bcls = '';
    if (!t) badge = 'KOSONG';
    else if (v.live) { badge = 'LIVE · SAMPAI PUKUL ' + (t.target || ''); bcls = 'live'; }
    else if (v.done) badge = 'SELESAI · SAMPAI PUKUL ' + (t.target || '');
    else if (v.phase === 'over' && (v.running || v.elapsed > 0)) { badge = 'LEWAT WAKTU'; bcls = 'over'; }
    else if (v.running) { badge = 'BERJALAN'; bcls = 'run'; }
    else if (v.elapsed > 0) { badge = 'JEDA'; bcls = 'pause'; }
    setText('nowState', badge);
    $('nowState').className = 'badge ' + bcls;

    // Perkiraan selesai segmen & akhir show
    let end = null;
    if (t) end = t.mode === 'up' && !v.total ? now : v.endsAt;
    if (end) end += off;   // jadikan waktu dinding (dengan koreksi jam)
    setText('nowEnd', end ? C.formatClock(end, tz, d.hour12, false) : '--:--');
    let showEnd = end;
    if (showEnd) {
      for (let i = v.index + 1; i < S.rundown.length; i++) {
        const n = S.rundown[i];
        if (n.mode === 'tod') { const tg = C.todTarget(n.target, tz, showEnd); if (tg) showEnd = Math.max(showEnd, tg); }
        else showEnd += n.duration * 1000;
      }
    }
    setText('showEnd', showEnd ? C.formatClock(showEnd, tz, d.hour12, false) : '--:--');
    // Batas akhir (hard time / curfew): peringatan bila perkiraan akhir show melewatinya
    const pe = S.plan && S.plan.end;
    $('curfewBox').hidden = !pe;
    if (pe) {
      const cf = C.todTarget(pe, tz, now + off);
      const diff = showEnd && cf ? Math.round((showEnd - cf) / 1000) : null;
      setText('curfewAt', pe);
      setText('curfewVal', diff == null ? '--' : diff > 0 ? 'AKHIR SHOW LEWAT +' + fmt(diff) : 'aman · sisa ' + fmt(-diff));
      const cls = diff > 0 ? 'over' : diff != null && diff > -300 ? 'warn' : 'ok';
      if ($('curfewBox').dataset.s !== cls) { $('curfewBox').dataset.s = cls; $('curfewBox').className = 'curfew ' + cls; }
    }
    setText('nowNext', v.next ? v.next.title : '—');

    // Offset jadwal (seperti Ontime): telat / lebih cepat dibanding jam rencana, dan jam perkiraan tiap segmen
    if (window.STSchedule && now - lastSched > 900) {
      lastSched = now;
      const sc = STSchedule.compute(S, now, tz);
      const started = v.running || v.elapsed > 0 || (S.report && S.report.items.length > 0);
      const ofs = $('nowOffset');
      ofs.hidden = sc.offset == null || !started;
      if (!ofs.hidden) {
        setText('nowOffset', STSchedule.offsetText(sc.offset));
        ofs.className = 'offs ' + (Math.abs(sc.offset) < 30 ? 'ok' : sc.offset > 0 ? 'late' : 'early');
      }
      document.querySelectorAll('#rows .rexp').forEach(el => {
        const i = +el.dataset.i, r = sc.rows[i];
        let txt = '', cls = 'rexp';
        if (r && r.planned != null && r.start != null && i >= sc.index && started) {
          const dm = Math.round((r.start - r.planned) / 60000);
          if (Math.abs(dm) >= 1) { txt = '→ ' + C.formatClock(r.start, tz, d.hour12, false); cls += dm > 0 ? ' late' : ' early'; }
        }
        if (el.textContent !== txt) { el.textContent = txt; el.className = cls; el.title = txt ? 'Perkiraan mulai (' + (cls.includes('late') ? 'telat' : 'lebih cepat') + ' dari rencana)' : ''; }
      });
    }

    // Tombol mulai/jeda
    const tb = $('btnToggle');
    let state = 'go', label = 'MULAI';
    if (!t || v.live) { state = 'live'; label = v.live ? 'LIVE' : 'MULAI'; }
    else if (v.running) { state = 'pause'; label = 'JEDA'; }
    else if (v.elapsed > 0) label = 'LANJUTKAN';
    if (tb.dataset.state !== state || tb.dataset.label !== label) {
      tb.dataset.state = state;
      tb.dataset.label = label;
      tb.className = 'btn big ' + (state === 'pause' ? 'pause' : state === 'go' ? 'go' : '');
      tb.disabled = state === 'live';
      tb.innerHTML = icon(state === 'pause' ? 'pause' : 'play', true) + '<span>' + label + '</span>';
    }

    const ad = $('activeDur');
    if (ad) {
      if (ad.textContent !== v.text) ad.textContent = v.text;
      ad.className = 'rd ph-' + v.phase;
      const row = ad.closest('.row');
      if (row) row.classList.toggle('over', v.phase === 'over' && (v.running || v.elapsed > 0));
    }
  }
  setInterval(tick, 100);

  // ───────── Pintasan keyboard ─────────
  document.addEventListener('keydown', e => {
    if (document.querySelector('dialog[open]')) return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    let handled = true;
    switch (e.key) {
      case ' ': case 'Spacebar': act('toggle'); break;
      case 'ArrowRight': act('next'); break;
      case 'ArrowLeft': act('prev'); break;
      case 'r': case 'R': act('reset'); break;
      case '+': case '=': act('add', { seconds: 60 }); break;
      case '-': case '_': act('sub', { seconds: 60 }); break;
      case 'f': case 'F': act('flash', { count: 6 }); break;
      case 'b': case 'B': act('blackout'); break;
      case 'd': case 'D': act('theme', { value: 'toggle' }); break;
      case 'o': case 'O': act('onair'); break;
      case 'j': case 'J': act('view'); break;
      case 't': case 'T': act('view', { value: 'message_toggle' }); break;
      case 'm': case 'M': msgText.focus(); break;
      case 'Escape': act('message_hide'); break;
      case 'PageDown': act('doc_next'); break;
      case 'PageUp': act('doc_prev'); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  });

  // ───────── Panel bertab: Layar · Video · Dokumen ─────────
  function showPanel(tab) {
    if (!document.querySelector('[data-ptab="' + tab + '"]')) tab = 'screen';
    document.querySelectorAll('[data-ptab]').forEach(b => { const on = b.dataset.ptab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    document.querySelectorAll('[data-ppane]').forEach(x => { x.hidden = x.dataset.ppane !== tab; });
    document.querySelectorAll('[data-pfor]').forEach(x => { x.hidden = x.dataset.pfor !== tab; });
    try { localStorage.setItem('st.ptab', tab); } catch (e) { /* abaikan */ }
  }
  $('pTabs').addEventListener('click', e => { const b = e.target.closest('[data-ptab]'); if (b) showPanel(b.dataset.ptab); });
  try { showPanel(localStorage.getItem('st.ptab') || 'screen'); } catch (e) { showPanel('screen'); }
  // file ditarik ke halaman → langsung ke tab Dokumen
  window.addEventListener('dragenter', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) showPanel('docs'); });
  // titik merah di tab = sedang tampil di layar panggung
  function renderTabDots() {
    const d = S.display, V = S.video || {}, m = S.media || {};
    $('tdScreen').className = 'tdot' + (d.blackout || d.onAir || d.view === 'message' ? ' on' : '');
    $('tdVideo').className = 'tdot' + (V.layout && V.layout !== 'timer' && V.src ? ' on' : '');
    $('tdDocs').className = 'tdot' + (m.visible && m.docId ? ' on' : '');
  }
  $('btnKeys').addEventListener('click', () => $('dlgKeys').showModal());

  // ───────── Dialog umum ─────────
  document.querySelectorAll('dialog').forEach(dlg => {
    dlg.addEventListener('click', e => {
      if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
    });
  });

  // ───────── Dialog: timer ─────────
  const form = $('formTimer');
  const F = name => form.elements[name];
  let editId = null;
  let editMode = 'down';

  function setMode(m) {
    editMode = m;
    $('segMode').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === m));
    $('fldDur').hidden = m === 'tod';
    $('fldTarget').hidden = m !== 'tod';
    $('durLabel').textContent = m === 'up' ? 'Batas waktu (kosongkan = tanpa batas)' : 'Durasi';
  }
  $('segMode').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) setMode(b.dataset.v); });
  $('quickDur').addEventListener('click', e => {
    const b = e.target.closest('[data-min]');
    if (b) F('duration').value = C.formatDur(+b.dataset.min * 60, +b.dataset.min >= 60);
  });

  function openTimer(id) {
    editId = id || null;
    const t = id ? S.rundown.find(x => x.id === id)
      : { title: 'Segmen ' + (S.rundown.length + 1), speaker: '', mode: 'down', duration: 300, target: '', yellow: 60, red: 15, start: '', pic: '', notes: '' };
    if (!t) return;
    $('dlgTimerTitle').textContent = id ? 'Edit timer' : 'Timer baru';
    F('title').value = t.title;
    F('speaker').value = t.speaker || '';
    setMode(t.mode);
    F('duration').value = t.mode === 'up' && !t.duration ? '' : C.formatDur(t.duration, t.duration >= 3600);
    F('target').value = t.target || '';
    F('start').value = t.start || '';
    F('pic').value = t.pic || '';
    F('notes').value = t.notes || '';
    F('yellow').value = C.formatDur(t.yellow);
    F('red').value = C.formatDur(t.red);
    $('btnDelete').hidden = !id;
    $('dlgTimer').showModal();
    setTimeout(() => F('title').select(), 30);
  }
  $('btnAdd').addEventListener('click', () => {
    if (S.plan && S.plan.locked) { ST.toast('Show terkunci — buka kunci dulu untuk menambah timer', 'err'); return; }
    openTimer(null);
  });

  form.addEventListener('submit', e => {
    e.preventDefault();
    const data = { title: F('title').value.trim() || 'Tanpa judul', speaker: F('speaker').value.trim(), mode: editMode,
      start: F('start').value, pic: F('pic').value.trim(), notes: F('notes').value.trim() };
    if (editMode === 'tod') {
      if (!F('target').value) { ST.toast('Isi jam selesai', 'err'); return; }
      data.target = F('target').value;
    } else {
      const raw = F('duration').value.trim();
      const dur = raw === '' ? (editMode === 'up' ? 0 : null) : C.parseDuration(raw, 'm');
      if (dur == null) { ST.toast('Format durasi salah — contoh 5:00 atau 5', 'err'); return; }
      if (editMode === 'down' && dur <= 0) { ST.toast('Durasi harus lebih dari 0', 'err'); return; }
      data.duration = dur;
    }
    for (const k of ['yellow', 'red']) {
      const raw = F(k).value.trim();
      const v = raw === '' ? 0 : C.parseDuration(raw, 's');
      if (v == null) { ST.toast('Format peringatan salah — contoh 1:00 atau 60', 'err'); return; }
      data[k] = v;
    }
    const p = editId ? act('timer_update', Object.assign({ id: editId }, data)) : act('timer_add', data);
    p.then(r => { if (r && r.ok) { $('dlgTimer').close(); ST.toast(editId ? 'Timer disimpan' : 'Timer ditambahkan'); } });
  });
  $('btnDelete').addEventListener('click', () => {
    const t = S.rundown.find(x => x.id === editId);
    if (!t || !confirm(`Hapus timer "${t.title}"?`)) return;
    act('timer_delete', { id: editId }).then(r => { if (r && r.ok) $('dlgTimer').close(); });
  });

  // ───────── Dialog: hubungkan perangkat ─────────
  function renderConnect() {
    if (ST.mode === 'cloud') {
      $('ipPick').hidden = true;
      $('connectNote').innerHTML = 'Versi online — perangkat cukup tersambung ke <b>internet</b> (Wi-Fi venue atau data seluler). ' +
        'Semua perangkat harus <b>login Google</b> dengan email kru. Link <b>Remote HP</b> &amp; <b>Controller</b> memuat kunci kontrol; link <b>Layar</b> hanya bisa melihat. ' +
        `Ruang: <b>${esc(ST.room.id)}</b>`;
      [['Hp', ST.link('/hp', true)], ['Display', ST.link('/display', false)], ['Share', ST.link('/share', false)], ['Back', ST.link('/backstage', false)], ['Mc', ST.link('/mc', false)], ['Ctrl', ST.link('/controller', true)]].forEach(([k, url]) => {
        $('url' + k).textContent = url;
        try { $('qr' + k).innerHTML = QR.svg(url); } catch (e) { $('qr' + k).textContent = ''; }
      });
      return;
    }
    const cl = S && !S.cloud && S.cloudSync ? S.cloudSync : null;
    const canNet = !!(cl && cl.links);
    $('connMode').hidden = !canNet;
    if (canNet && connMode === 'net') {
      $('ipPick').hidden = true;
      const st = cl.status === 'online' ? '' : ' <b style="color:var(--amber)">Saat ini aplikasi belum tersambung internet — link ini mulai jalan begitu internet ada.</b>';
      $('connectNote').innerHTML = 'Lewat internet — HP / laptop cukup punya <b>internet</b> (Wi-Fi mana saja atau data seluler), tidak harus satu Wi-Fi. Perangkat harus <b>login Google</b> dengan email kru.' + st;
      [['Hp', cl.links.hp], ['Display', cl.links.display], ['Share', cl.links.share], ['Back', cl.links.backstage || cl.links.display.replace('/display', '/backstage')], ['Mc', cl.links.mc || cl.links.display.replace('/display', '/mc')], ['Ctrl', cl.links.controller]].forEach(([k, url]) => {
        $('url' + k).textContent = url;
        try { $('qr' + k).innerHTML = QR.svg(url); } catch (e) { $('qr' + k).textContent = ''; }
      });
      return;
    }
    if (!info) { loadInfo().then(j => { if (j) renderConnect(); }); return; }
    $('connectNote').innerHTML = canNet ? 'Wi-Fi venue — tetap jalan <b>tanpa internet</b>. Perangkat harus tersambung ke <b>Wi-Fi / LAN yang sama</b> dengan komputer ini.'
      : 'Semua perangkat harus tersambung ke <b>Wi-Fi / LAN yang sama</b> dengan komputer ini. Scan QR dengan kamera HP, atau ketik alamatnya di browser.';
    const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
    const pick = $('ipPick');
    pick.hidden = !(local && info.ips.length > 1);
    if (!pick.hidden) {
      const sel = $('ipSelect');
      if (sel.options.length !== info.ips.length) sel.innerHTML = info.ips.map(ip => `<option>${esc(ip)}</option>`).join('');
      sel.value = selectedIp || info.ips[0];
    }
    const base = ST.baseUrl(info, local ? (selectedIp || info.ips[0]) : '');
    const kh = ST.localKey ? '#k=' + ST.localKey : '';
    [['Hp', '/hp'], ['Display', '/display'], ['Share', '/share'], ['Back', '/backstage'], ['Mc', '/mc'], ['Ctrl', '/controller']].forEach(([k, p]) => {
      const url = base + p + kh;
      $('url' + k).textContent = url;
      try { $('qr' + k).innerHTML = QR.svg(url); } catch (e) { $('qr' + k).textContent = ''; }
    });
    if (local && !info.ips.length) ST.toast('Komputer ini belum tersambung ke jaringan Wi-Fi/LAN', 'err');
  }
  let connMode = 'net';
  $('connMode').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    connMode = b.dataset.v;
    $('connMode').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    renderConnect();
  });
  $('btnConnect').addEventListener('click', () => {
    // Default: lewat internet bila aplikasi sedang online, selain itu Wi-Fi venue.
    connMode = S && S.cloudSync && S.cloudSync.status === 'online' ? 'net' : 'lan';
    $('connMode').querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.v === connMode));
    renderConnect();
    $('dlgConnect').showModal();
  });
  $('ipSelect').addEventListener('change', e => { selectedIp = e.target.value; renderConnect(); });
  document.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => ST.copy($(b.dataset.copy).textContent)));

  // ───────── Dialog: pengaturan ─────────
  const TZS = [
    ['Asia/Jakarta', 'WIB — Jakarta, Bandung, Surabaya, Medan, Pontianak'],
    ['Asia/Makassar', 'WITA — Bali, Makassar, Balikpapan, Mataram'],
    ['Asia/Jayapura', 'WIT — Jayapura, Ambon, Sorong'],
    ['Asia/Singapore', 'Singapura / Kuala Lumpur'],
    ['Asia/Bangkok', 'Bangkok / Ho Chi Minh'],
    ['Asia/Hong_Kong', 'Hong Kong / Taipei / Manila'],
    ['Asia/Tokyo', 'Tokyo / Seoul'],
    ['Asia/Dubai', 'Dubai'],
    ['Asia/Riyadh', 'Riyadh / Mekkah'],
    ['Australia/Sydney', 'Sydney'],
    ['Europe/London', 'London'],
    ['Europe/Amsterdam', 'Amsterdam / Paris / Berlin'],
    ['America/New_York', 'New York'],
    ['America/Los_Angeles', 'Los Angeles'],
    ['UTC', 'UTC'],
  ];

  function tzOptions() {
    const here = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return ''; } })();
    const opts = [['', S.cloud ? 'Otomatis — ikut zona waktu tiap perangkat'
      : `Otomatis — ikut komputer server (${S.serverTz || 'lokal'}${C.tzLabel(S.serverTz) ? ' · ' + C.tzLabel(S.serverTz) : ''})`]];
    if (here && here !== S.serverTz && !TZS.some(z => z[0] === here)) opts.push([here, 'Lokasi laptop ini — ' + here]);
    return opts.concat(TZS).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  }

  function fillSettings() {
    const d = S.display;
    $('setPresets').value = S.presets.join('\n');
    $('setRemote').checked = d.remoteControl !== false;
    renderQlab();
    renderSync();
    renderAccount();
  }
  $('btnSettings').addEventListener('click', () => { fillSettings(); $('dlgSettings').showModal(); });
  $('setTabs').addEventListener('click', e => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    $('setTabs').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== b.dataset.tab; });
  });
  $('saveUmum').addEventListener('click', () => {
    Promise.all([
      act('display', { remoteControl: $('setRemote').checked }),
      act('presets', { list: $('setPresets').value.split('\n') }),
    ]).then(r => { if (r.every(x => x && x.ok)) { ST.toast('Pengaturan disimpan'); $('dlgSettings').close(); } });
  });

  const CMDS = [
    ['Timer'],
    ['/timer/start', '/api/start', 'Mulai / lanjutkan timer aktif'],
    ['/timer/start 3', '/api/start?index=3', 'Mulai timer nomor 3 dari awal'],
    ['/timer/pause', '/api/pause', 'Jeda'],
    ['/timer/toggle', '/api/toggle', 'Mulai ↔ jeda'],
    ['/timer/reset', '/api/reset', 'Ulang timer aktif'],
    ['/timer/next', '/api/next', 'Timer berikutnya'],
    ['/timer/prev', '/api/prev', 'Timer sebelumnya'],
    ['/timer/load 2', '/api/load?index=2', 'Pilih timer nomor 2 (tanpa mulai)'],
    ['/timer/add 60', '/api/add?seconds=60', 'Tambah waktu (detik, atau "1m")'],
    ['/timer/sub 30', '/api/sub?seconds=30', 'Kurangi waktu'],
    ['/timer/set "5:00"', '/api/set?time=5:00', 'Ubah durasi timer aktif'],
    ['Pesan'],
    ['/message "WRAP UP" "red"', '/api/message?text=WRAP%20UP&color=red', 'Tampilkan pesan (white / yellow / green / red)'],
    ['/message/hide', '/api/message/hide', 'Sembunyikan pesan'],
    ['Layar'],
    ['/display/flash', '/api/flash', 'Kedipkan layar'],
    ['/display/blackout 1', '/api/blackout?on=1', 'Blackout (0 = mati, tanpa angka = bolak-balik)'],
    ['/display/onair 1', '/api/onair?on=1', 'Indikator ON AIR'],
    ['/display/theme day', '/api/theme?value=day', 'Mode day / night / auto / toggle'],
    ['/display/brightness 70', '/api/brightness?value=70', 'Kecerahan 5–100'],
    ['/display/view clock', '/api/view?value=clock', 'Jam besar (clock), hanya pesan (message) atau timer'],
    ['Dokumen & presentasi'],
    ['/doc/show 1', '/api/doc/show?index=1', 'Tampilkan dokumen nomor 1 (urutan di daftar)'],
    ['/doc/next', '/api/doc/next', 'Halaman / slide berikutnya'],
    ['/doc/prev', '/api/doc/prev', 'Halaman / slide sebelumnya'],
    ['/doc/page 5', '/api/doc/page?page=5', 'Lompat ke halaman 5'],
    ['/doc/hide', '/api/doc/hide', 'Kembali ke timer'],
    ['Output & video'],
    ['/video/layout timer', '/api/video/layout?value=timer', 'Tampilkan timer saja'],
    ['/video/layout source', '/api/video/layout?value=source', 'Tampilkan sumber video (kamera / HDMI / share)'],
    ['/video/layout mix', '/api/video/layout?value=mix', 'Video + timer di atasnya'],
  ];
  let qlabRendered = '';
  function cloudBody(httpPath) {
    const [p, q] = httpPath.split('?');
    const body = { a: STEngine.normalizeAction(p) };
    new URLSearchParams(q || '').forEach((v, k) => { body[k] = /^\d+$/.test(v) ? +v : v; });
    body.t = { '.sv': 'timestamp' };
    return JSON.stringify(body);
  }
  function renderQlabCloud() {
    const url = `${ST.databaseURL}/cmd/${ST.room.id}/${ST.room.key}.json`;
    $('qlabIntro').innerHTML = 'Versi online: QLab memicu timer lewat <b>Script Cue</b> yang mengirim perintah ke ruang ini lewat internet ' +
      '(jeda ± 0,3–1 detik, dan <b>controller ini harus tetap terbuka</b> untuk meneruskannya). ' +
      'Untuk OSC langsung tanpa internet, jalankan versi server lokal (<code>start.command</code>).';
    $('qlabSteps').innerHTML =
      '<li>Di QLab buat <b>Script Cue</b>, lalu tempel perintah dari kolom tengah (klik untuk menyalin).</li>' +
      '<li>Bitfocus Companion / Stream Deck / aplikasi lain: kirim <b>HTTP POST</b> ke alamat di bawah, isinya JSON dari kolom kiri. Bagian <code>{".sv":"timestamp"}</code> wajib ada.</li>' +
      `<li>Alamat perintah ruang ini (rahasia, memuat kunci kontrol): <code id="qUrl" title="Klik untuk menyalin">${esc(url)}</code></li>`;
    $('cmdHead').innerHTML = '<th>Isi JSON (HTTP POST)</th><th>Script Cue QLab</th><th>Fungsi</th>';
    $('qStatusLine').textContent = 'Status JSON (/api/status) hanya tersedia di versi server lokal.';
    const table = $('cmdTable').closest('table');
    table.classList.add('cloud');
    if (qlabRendered === url) return;
    qlabRendered = url;
    $('cmdTable').innerHTML = CMDS.map(r => {
      if (r.length === 1) return `<tr class="grp"><td colspan="3">${esc(r[0])}</td></tr>`;
      const body = cloudBody(r[1]);
      const script = `do shell script "curl -s -X POST -d '${body.replace(/"/g, '\\"')}' '${url}'"`;
      return `<tr><td><code title="Klik untuk menyalin">${esc(body)}</code></td><td><code title="Klik untuk menyalin">${esc(script)}</code></td><td>${esc(r[2])}</td></tr>`;
    }).join('');
  }
  function renderQlab() {
    if (!info) return;
    if (info.cloud) { renderQlabCloud(); return; }
    const ip = info.ips[0] || location.hostname;
    const http = `http://${ip}:${info.port}`;
    const pinQ = info.pin ? 'pin=PIN' : '';
    const key = ip + info.port + info.oscPort + info.pin + ST.localKey;
    $('qIp').textContent = ip;
    $('qPort').textContent = info.oscPort;
    $('qCurl').textContent = `do shell script "curl -s 'http://127.0.0.1:${info.port}/api/start${pinQ ? '?' + pinQ : ''}'"`;  // localhost: tanpa kunci
    $('qStatus').textContent = `${http}/api/status${ST.localKey ? '?k=' + ST.localKey : ''}`;
    $('qlabIntro').innerHTML = `Server menerima <b>OSC lewat UDP</b> di <b>${esc(ip)}</b> port <b>${info.oscPort}</b>, dan <b>HTTP</b> di <b>${esc(http)}</b>.` +
      (info.pin ? ' <b>PIN aktif:</b> tambahkan <code>pin=PIN</code> pada setiap URL HTTP (OSC tidak perlu PIN).' : '');
    if (key === qlabRendered) return;
    qlabRendered = key;
    $('cmdTable').innerHTML = CMDS.map(r => {
      if (r.length === 1) return `<tr class="grp"><td colspan="3">${esc(r[0])}</td></tr>`;
      let url = http + r[1];
      if (pinQ) url += (url.includes('?') ? '&' : '?') + pinQ;
      if (ST.localKey) url += (url.includes('?') ? '&' : '?') + 'k=' + ST.localKey;
      return `<tr><td><code title="Klik untuk menyalin">${esc(r[0])}</code></td><td><code title="Klik untuk menyalin">${esc(url)}</code></td><td>${esc(r[2])}</td></tr>`;
    }).join('');
  }
  $('cmdTable').addEventListener('click', e => { const c = e.target.closest('code'); if (c) ST.copy(c.textContent); });
  $('qlabSteps').addEventListener('click', e => { const c = e.target.closest('#qUrl'); if (c) ST.copy(c.textContent); });

  // ───────── Pengaturan: offline & online ─────────
  // Status sinkron online aplikasi (server lokal) — dipakai chip di header & tab Offline & online
  const CLOUD_TXT = {
    online: ['ok', 'Tersinkron online', 'Isi show tersimpan di ruang online & ikut berubah dari web / HP mana saja. Versi web yang dibuka dengan akun Google yang sama otomatis masuk ke ruang ini; membuka / membuat ruang lain di web membuat aplikasi ikut pindah.'],
    connecting: ['wait', 'Menyambung ke online…', 'Menghubungi ruang online…'],
    offline: ['wait', 'Offline — aplikasi tetap jalan', 'Tidak ada internet. Aplikasi, layar & HP di Wi-Fi venue tetap jalan normal; perubahan dikirim otomatis saat internet kembali.'],
    error: ['bad', 'Sinkron bermasalah', ''],
    login: ['wait', 'Belum login', 'Masuk dengan akun Google kru (Pengaturan → Akun & akses) supaya isi show tersimpan online.'],
    off: ['off', 'Sinkron online mati', 'Aplikasi hanya jalan di Wi-Fi venue. HP di luar jaringan ini tidak bisa tersambung.'],
  };
  function cloudInfo() {
    const c = (S && S.cloudSync) || {};
    const st = CLOUD_TXT[c.status] ? c.status : 'off';
    const t = CLOUD_TXT[st] || CLOUD_TXT.off;
    return { c, st, cls: t[0], title: t[1], text: c.error && st !== 'online' ? c.error : t[2] };
  }
  function renderCloudChip() {
    const chip = $('cloudChip');
    const cs = S && S.cloudSync;
    if (!cs || S.cloud || (!cs.app && !cs.linked)) { chip.hidden = true; return; }
    const i = cloudInfo();
    chip.hidden = false;
    chip.className = 'pill cloudchip ' + i.cls;
    chip.querySelector('span').textContent = i.st === 'online' ? 'Online' : i.st === 'offline' ? 'Offline' : i.st === 'off' ? 'Online mati' : i.st === 'error' ? 'Online error' : 'Menyambung…';
    chip.title = i.title + (i.text ? ' — ' + i.text : '');
  }
  $('cloudChip').addEventListener('click', () => {
    fillSettings();
    $('setTabs').querySelector('[data-tab=sync]').click();
    $('dlgSettings').showModal();
  });
  function renderSync() {
    if (!S) return;
    $('syncLocal').hidden = !!S.cloud;
    $('syncCloud').hidden = !S.cloud;
    if (S.cloud) { $('syncCtrlLink').textContent = ST.link('/controller', true); return; }
    const i = cloudInfo();
    $('cloudDot').className = 'dot ' + (i.cls === 'bad' ? '' : i.cls);
    $('cloudTitle').textContent = i.title + (i.c.room ? ` · ruang ${i.c.room}` : '');
    $('cloudText').textContent = i.text;
    $('cloudText').className = 'st-status' + (i.cls === 'bad' ? ' error' : '');
    const logged = !!(S.account && S.account.loggedIn);
    $('cloudOn').hidden = !(i.c.off || (!i.c.linked && i.st === 'off'));
    $('cloudOn').disabled = !logged;
    $('cloudOff').hidden = !!i.c.off || !i.c.linked;
    $('cloudOpen').hidden = !(i.c.links && i.c.links.controller);
    if (i.st === 'error' && !renderSync.opened) { renderSync.opened = true; document.querySelector('.cloud-more').open = true; }
  }
  function syncPost(sub, body, okMsg) {
    return fetch('/api/sync/' + sub, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ST.pinHeader()), body: JSON.stringify(body || {}) })
      .then(r => r.json()).catch(() => ({ ok: false, error: 'Aplikasi tidak menjawab' }))
      .then(j => { if (j && j.ok) { if (okMsg) ST.toast(okMsg); } else ST.toast((j && j.error) || 'Gagal', 'err'); return j; });
  }
  $('cloudOn').addEventListener('click', () => {
    const c = (S && S.cloudSync) || {};
    syncPost(c.linked ? 'on' : 'create', c.linked ? {} : { join: true }, 'Sinkron online aktif');
  });
  $('cloudOff').addEventListener('click', () => {
    if (!confirm('Matikan sinkron online?\nAplikasi tetap jalan di Wi-Fi venue, tapi web & HP lewat internet tidak ikut berubah.')) return;
    syncPost('off', {}, 'Sinkron online dimatikan');
  });
  $('cloudOpen').addEventListener('click', () => { const c = S.cloudSync || {}; if (c.links) window.open(c.links.controller, '_blank'); });
  $('syncPrefer').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    $('syncPrefer').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  });
  $('cloudLink').addEventListener('click', () => {
    const link = $('syncLink').value.trim();
    if (!link) { ST.toast('Tempel dulu link controller versi online', 'err'); return; }
    const prefer = $('syncPrefer').querySelector('.on').dataset.v;
    if (!confirm(prefer === 'online'
      ? 'Sambungkan ke ruang itu dan PAKAI ISI RUANG ONLINE?\nRundown, pesan cepat, dokumen, lirik, logo & gaya layar di aplikasi ini akan DIGANTI.'
      : 'Sambungkan ke ruang itu dan PAKAI ISI APLIKASI INI?\nIsi ruang online itu akan DIGANTI.')) return;
    $('cloudLink').disabled = true;
    syncPost('link', { link, prefer }, 'Tersambung ke ruang online').then(j => { $('cloudLink').disabled = false; if (j && j.ok) $('syncLink').value = ''; });
  });
  $('cloudNew').addEventListener('click', () => {
    if (!confirm('Buat ruang online baru berisi show di aplikasi ini?\nLink web / HP lama (ruang sebelumnya) tidak ikut berubah lagi.')) return;
    syncPost('create', { force: true }, 'Ruang online baru dibuat');
  });
  $('syncCopy').addEventListener('click', () => ST.copy($('syncCtrlLink').textContent));
  $('roomDelete').addEventListener('click', () => {
    if (!confirm('Hapus ruang online ini?\n\nSemua rundown, dokumen, lirik & logo di internet akan dihapus, dan semua link ruang ini (layar, HP, controller) berhenti bekerja.')) return;
    ST.deleteRoom().then(r => {
      if (r.ok) { ST.toast('Ruang dihapus'); setTimeout(() => location.replace('/'), 800); }
      else ST.toast(r.error || 'Gagal menghapus ruang', 'err');
    });
  });

  // ───────── Dialog: gaya tampilan layar ─────────
  const dlgStyle = $('dlgStyle');
  const spv = $('stylePreview'), sifr = spv.querySelector('iframe');
  const AUTO_COLOR = { digitColor: '#ffffff', textColor: '#ffffff', bgColor: '#000000', warnColor: '#ffc400', dangerColor: '#ff3131', clockColor: '#ffffff' };
  function scaleStyle() { if (spv.clientWidth) sifr.style.transform = 'scale(' + (spv.clientWidth / 1920) + ')'; }
  if (window.ResizeObserver) new ResizeObserver(scaleStyle).observe(spv);

  let pend = null, pendTimer = null;
  function sendStyle(p, wait) {
    pend = Object.assign(pend || {}, p);
    clearTimeout(pendTimer);
    pendTimer = setTimeout(() => { const x = pend; pend = null; act('display', x); }, wait == null ? 120 : wait);
  }
  const offText = sec => {
    if (!sec) return '0 dtk';
    const a = Math.abs(sec), sign = sec < 0 ? '−' : '+';
    return sign + (a >= 60 ? Math.floor(a / 60) + ' mnt' + (a % 60 ? ' ' + (a % 60) + ' dtk' : '') : a + ' dtk');
  };
  function fillStyle() {
    const d = S.display, focus = document.activeElement;
    const live = el => el !== focus;
    dlgStyle.querySelectorAll('[data-c]').forEach(el => {
      const k = el.dataset.c;
      if (live(el)) el.value = d[k] || AUTO_COLOR[k] || '#ffffff';
      el.classList.toggle('auto', k !== 'frameColor' && !d[k]);
    });
    dlgStyle.querySelectorAll('[data-auto]').forEach(el => { el.checked = !d[el.dataset.auto]; });
    dlgStyle.querySelectorAll('[data-s]').forEach(el => {
      const k = el.dataset.s;
      if (live(el) && !pend) el.value = d[k];
      const v = dlgStyle.querySelector(`[data-v="${k}"]`);
      if (v) v.textContent = k === 'frameWidth' ? el.value : el.value + '%';
    });
    dlgStyle.querySelectorAll('[data-b]').forEach(el => { el.checked = d[el.dataset.b] !== false; });
    $('segWeight').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === (d.digitWeight || 'bold')));
    $('segFrame').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === (d.frame || 'none')));
    $('segH12').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === (d.hour12 ? '1' : '0')));
    $('frameColorRow').hidden = d.frame !== 'solid';
    if (live($('sBrand'))) $('sBrand').value = d.brand || '';
    if (live($('sTeam'))) $('sTeam').value = d.team || '';
    if (live($('sTimesUp'))) $('sTimesUp').value = d.timesUpText || 'TIMES UP!';
    $('sTimesUp').disabled = d.timesUp === false;
    const tzSel = $('sTz');
    if (!tzSel.options.length) tzSel.innerHTML = tzOptions();
    if (live(tzSel)) tzSel.value = d.timezone || '';
    $('offVal').textContent = offText(d.clockOffset || 0);
    ['event', 'team'].forEach(slot => {
      const box = $(slot === 'event' ? 'logoEventBox' : 'logoTeamBox');
      const lg = (S.logos || {})[slot];
      const k = lg ? lg.id : '';
      dlgStyle.querySelector(`[data-logo-del="${slot}"]`).disabled = !lg;
      if (box.dataset.k === k) return;
      box.dataset.k = k;
      if (!lg) { box.innerHTML = '<span>Belum ada logo</span>'; return; }
      box.innerHTML = '<span>Memuat…</span>';
      ST.docUrl(lg).then(url => { if (box.dataset.k === k) box.innerHTML = `<img src="${esc(url)}" alt="">`; },
        () => { if (box.dataset.k === k) box.innerHTML = '<span>Gagal memuat</span>'; });
    });
  }
  $('btnStyle').addEventListener('click', () => {
    if (!S) return;
    $('sTz').innerHTML = tzOptions();
    fillStyle();
    dlgStyle.showModal();
    sifr.src = ST.link('/display', false, '?preview=1');
    scaleStyle();
  });
  dlgStyle.addEventListener('close', () => { sifr.src = 'about:blank'; });
  dlgStyle.querySelectorAll('[data-c]').forEach(el => el.addEventListener('input', () => {
    el.classList.remove('auto');
    const a = dlgStyle.querySelector(`[data-auto="${el.dataset.c}"]`);
    if (a) a.checked = false;
    sendStyle({ [el.dataset.c]: el.value });
  }));
  dlgStyle.querySelectorAll('[data-auto]').forEach(el => el.addEventListener('change', () => {
    const k = el.dataset.auto;
    const c = dlgStyle.querySelector(`[data-c="${k}"]`);
    sendStyle({ [k]: el.checked ? '' : c.value }, 0);
  }));
  dlgStyle.querySelectorAll('[data-s]').forEach(el => el.addEventListener('input', () => {
    const k = el.dataset.s;
    const v = dlgStyle.querySelector(`[data-v="${k}"]`);
    if (v) v.textContent = k === 'frameWidth' ? el.value : el.value + '%';
    sendStyle({ [k]: +el.value });
  }));
  dlgStyle.querySelectorAll('[data-b]').forEach(el => el.addEventListener('change', () => sendStyle({ [el.dataset.b]: el.checked }, 0)));
  $('segWeight').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) sendStyle({ digitWeight: b.dataset.v }, 0); });
  $('segFrame').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) sendStyle({ frame: b.dataset.v }, 0); });
  $('segH12').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) sendStyle({ hour12: b.dataset.v === '1' }, 0); });
  $('sBrand').addEventListener('input', e => sendStyle({ brand: e.target.value.trim() }, 400));
  $('sTeam').addEventListener('input', e => sendStyle({ team: e.target.value.trim() }, 400));
  $('sTimesUp').addEventListener('input', e => { const v = e.target.value.trim(); if (v) sendStyle({ timesUpText: v }, 400); });
  $('sTimesUp').addEventListener('change', e => { if (!e.target.value.trim()) { e.target.value = 'TIMES UP!'; sendStyle({ timesUpText: 'TIMES UP!' }, 0); } });
  $('sTz').addEventListener('change', e => sendStyle({ timezone: e.target.value }, 0));
  dlgStyle.querySelectorAll('[data-off]').forEach(b => b.addEventListener('click', () => {
    const delta = +b.dataset.off;
    const cur = (pend && pend.clockOffset != null) ? pend.clockOffset : (S.display.clockOffset || 0);
    const next = delta === 0 ? 0 : Math.max(-86400, Math.min(86400, cur + delta));
    $('offVal').textContent = offText(next);
    sendStyle({ clockOffset: next }, 250);
  }));
  $('styleReset').addEventListener('click', () => {
    if (confirm('Kembalikan warna, ukuran, bingkai & tampilan jam ke bawaan?\n(Nama acara, logo, dan zona waktu tidak berubah.)')) act('style_reset');
  });
  dlgStyle.querySelectorAll('[data-logo-in]').forEach(inp => inp.addEventListener('change', () => {
    const f = inp.files[0], slot = inp.dataset.logoIn;
    inp.value = '';
    if (!f) return;
    const box = $(slot === 'event' ? 'logoEventBox' : 'logoTeamBox');
    box.innerHTML = '<span>Mengunggah…</span>';
    box.dataset.k = '…';
    ST.uploadLogo(slot, f).then(r => {
      box.dataset.k = '';
      if (r && r.ok) ST.toast('Logo dipasang');
      else ST.toast((r && r.error) || 'Upload logo gagal', 'err');
      if (S) fillStyle();
    });
  }));
  dlgStyle.querySelectorAll('[data-logo-del]').forEach(b => b.addEventListener('click', () => {
    const slot = b.dataset.logoDel;
    if (confirm(`Hapus logo ${slot === 'event' ? 'acara' : 'tim'}?`)) act('logo_clear', { slot });
  }));

  // ───────── Output & sumber video ─────────
  let localCams = [];
  const POS_NAMES = { tl: 'kiri atas', tc: 'tengah atas', tr: 'kanan atas', ml: 'kiri tengah', mc: 'tengah', mr: 'kanan tengah', bl: 'kiri bawah', bc: 'tengah bawah', br: 'kanan bawah' };
  function srcKey(x) { return x ? [x.type, x.label, x.id].join('|') : ''; }
  function renderVideo() {
    const V = S.video || {};
    $('segLayout').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === (V.layout || 'timer')));
    const cur = srcKey(V.src);
    const items = [];
    const seen = {};
    const cams = [].concat(S.devices || [], localCams);
    cams.forEach(l => { if (l && !seen[l]) { seen[l] = 1; items.push({ type: 'device', label: l, name: l, meta: /capture|hdmi|cam link|elgato|uvc|usb video|av\.?io|magewell|blackmagic/i.test(l) ? 'Capture card HDMI' : 'Kamera' }); } });
    if (V.src && V.src.type === 'device' && V.src.label && !seen[V.src.label]) items.push({ type: 'device', label: V.src.label, name: V.src.label, meta: 'Tidak terdeteksi saat ini', off: true });
    items.push({ type: 'device', label: '', name: 'Kamera pertama (otomatis)', meta: 'Kamera / capture card apa pun di komputer layar' });
    (S.shares || []).filter(x => x.kind !== 'out').forEach(x => items.push({ type: 'share', id: x.id, name: x.name, meta: 'Share layar lewat jaringan', live: true }));
    if (V.src && V.src.type === 'share' && !(S.shares || []).some(x => x.id === V.src.id)) items.push({ type: 'share', id: V.src.id, name: V.src.name || 'Laptop', meta: 'Share layar belum aktif', off: true });
    const html = items.map(it => {
      const k = srcKey({ type: it.type, label: it.label || '', id: it.id || '' });
      const on = k === cur;
      return `<button class="src${on ? ' on' : ''}" data-src='${esc(JSON.stringify({ type: it.type, label: it.label || '', id: it.id || '', name: it.name }))}'>
        <span class="si">${icon(it.type === 'share' ? 'monitor' : 'video')}</span>
        <span><span class="sn">${esc(it.name)}</span><br><span class="sm">${esc(it.meta)}</span></span>
        <span>${on ? '<span class="badge run">DIPILIH</span>' : it.live ? '<span class="badge live">AKTIF</span>' : it.off ? '<span class="badge">OFF</span>' : ''}</span>
      </button>`;
    }).join('');
    if ($('srcList').dataset.h !== html) { $('srcList').innerHTML = html; $('srcList').dataset.h = html; }
    $('srcHint').textContent = V.src ? '' : 'Pilih sumber, lalu tekan "Sumber video" atau "Video + timer".';
    const mix = V.layout === 'mix' || (V.src && V.layout !== 'source');
    $('ovlCtl').classList.toggle('on', !!V.src && mix);
    $('ovlPos').querySelectorAll('button').forEach(b => { b.classList.toggle('on', b.dataset.p === V.pos); b.title = 'Timer di ' + POS_NAMES[b.dataset.p]; });
    if (document.activeElement !== $('ovlSize')) $('ovlSize').value = V.size;
    if (document.activeElement !== $('ovlBg')) $('ovlBg').value = V.bg;
    $('ovlSizeV').textContent = $('ovlSize').value + '%';
    $('ovlBgV').textContent = $('ovlBg').value + '%';
    $('ovlTitle').checked = V.title !== false;
    $('segFit').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === V.fit));
  }
  $('segLayout').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) act('video_layout', { value: b.dataset.v }); });
  $('srcList').addEventListener('click', e => {
    const b = e.target.closest('[data-src]');
    if (!b) return;
    const p = JSON.parse(b.dataset.src);
    if (S.video.layout === 'timer') p.layout = 'source';
    act('video_source', p);
  });
  $('ovlPos').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) act('video_overlay', { pos: b.dataset.p }); });
  let ovlTimer = null, ovlPend = {};
  ['ovlSize', 'ovlBg'].forEach(id => $(id).addEventListener('input', () => {
    $(id + 'V').textContent = $(id).value + '%';
    ovlPend[id === 'ovlSize' ? 'size' : 'bg'] = +$(id).value;
    clearTimeout(ovlTimer);
    ovlTimer = setTimeout(() => { const p = ovlPend; ovlPend = {}; act('video_overlay', p); }, 100);
  }));
  $('ovlTitle').addEventListener('change', e => act('video_overlay', { title: e.target.checked }));
  $('segFit').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) act('video_overlay', { fit: b.dataset.v }); });
  function scanCams(ask) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      if (ask) ST.toast('Daftar kamera hanya tersedia lewat https / aplikasi / komputer FOH', 'err');
      return Promise.resolve();
    }
    const first = ask ? navigator.mediaDevices.getUserMedia({ video: true, audio: false }).then(st => st.getTracks().forEach(t => t.stop())) : Promise.resolve();
    return first.then(() => navigator.mediaDevices.enumerateDevices()).then(all => {
      localCams = all.filter(d => d.kind === 'videoinput' && d.label).map(d => d.label);
      if (S) renderVideo();
      if (ask) ST.toast(localCams.length ? localCams.length + ' kamera / capture card ditemukan' : 'Tidak ada kamera / capture card terdeteksi', localCams.length ? '' : 'err');
    }).catch(e => { if (ask) ST.toast(e && e.name === 'NotAllowedError' ? 'Izin kamera ditolak' : 'Tidak bisa membaca kamera', 'err'); });
  }
  $('btnScanCams').addEventListener('click', () => scanCams(true));
  ST.ready.then(() => scanCams(false));
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => scanCams(false));
  $('btnShareHelp').addEventListener('click', () => { renderConnect(); $('dlgConnect').showModal(); });

  // ───────── Buka layar panggung di monitor kedua, langsung layar penuh ─────────
  function openStage(e) {
    e.preventDefault();
    if (window.stApp && window.stApp.openDisplay) { window.stApp.openDisplay(); return; }
    const url = ST.link('/display', false);
    const plain = () => { const w = window.open(url, 'st_stage'); if (!w) location.href = url; };
    if (!('getScreenDetails' in window)) { plain(); return; }
    window.getScreenDetails().then(sd => {
      const cur = sd.currentScreen;
      const other = sd.screens.filter(x => x !== cur);
      const t = other.find(x => !x.isPrimary) || other[0];
      if (!t) { ST.toast('Monitor kedua tidak terdeteksi — layar dibuka di jendela baru'); plain(); return; }
      const feat = `popup,left=${t.availLeft},top=${t.availTop},width=${t.availWidth},height=${t.availHeight},fullscreen`;
      const w = window.open(url, 'st_stage', feat);
      if (!w) { ST.toast('Popup diblokir — izinkan popup untuk situs ini, lalu klik Buka layar lagi', 'err'); return; }
      ST.toast('Layar panggung dibuka di ' + (t.label || 'monitor kedua'));
    }, () => plain());
  }

  // ───────── Akun & akses ─────────
  let stopAllowed = null;
  function renderAccount() {
    if (!S) return;
    const me = $('accMe');
    if (S.cloud) {
      const u = ST.user || {};
      me.innerHTML = `<span>Masuk sebagai <b>${esc(u.email || '—')}</b>${u.admin ? ' · <span class="badge live">ADMIN</span>' : ''}</span><button class="btn sm" id="accOut">Keluar</button>`;
      $('accAdmin').hidden = !u.admin;
      $('accNotAdmin').hidden = !!u.admin;
      $('accLocal').hidden = true;
      if (u.admin && !stopAllowed) {
        stopAllowed = ST.watchAllowed(list => {
          $('accList').innerHTML = list === null ? '<li class="empty">Tidak bisa membaca daftar</li>'
            : list.length ? list.map(x => `<li><span>${esc(x.email)}</span><button class="btn sm ghost danger" data-del="${esc(x.email)}">Hapus</button></li>`).join('')
            : '<li class="empty">Belum ada kru. Tambahkan email di atas.</li>';
        });
      }
    } else {
      const a = S.account || {};
      me.innerHTML = a.email
        ? `<span>Aplikasi masuk sebagai <b>${esc(a.email)}</b></span><button class="btn sm" id="accOut">Keluar</button>`
        : '<span>Belum masuk dengan akun Google (diperlukan untuk sinkron dengan versi online)</span><button class="btn sm primary" id="accIn">Masuk dengan Google</button>';
      $('accAdmin').hidden = true;
      $('accNotAdmin').hidden = true;
      $('accLocal').hidden = false;
    }
    $('syncAcct').innerHTML = S.cloud ? '' : me.innerHTML.replace(/id="acc(Out|In)"/, 'id="sync$1"');
  }
  document.addEventListener('click', e => {
    const t = e.target.closest('#accOut, #syncOut, #accIn, #syncIn');
    if (!t) return;
    if (/Out$/.test(t.id)) { if (confirm('Keluar dari akun ini?')) ST.signOut(); return; }
    fetch('/api/app/login-start', { method: 'POST' }).then(r => r.json()).then(j => {
      if (j && j.url) { window.open(j.url, '_blank'); ST.toast('Lanjutkan login di browser yang terbuka'); }
      else ST.toast((j && j.error) || 'Tidak bisa memulai login', 'err');
    });
  });
  $('accAddBtn').addEventListener('click', () => {
    const v = $('accEmail').value.trim();
    ST.setAllowed(v, true).then(r => { if (r.ok) { $('accEmail').value = ''; ST.toast(v + ' ditambahkan'); } else ST.toast(r.error, 'err'); });
  });
  $('accEmail').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('accAddBtn').click(); } });
  $('accList').addEventListener('click', e => {
    const b = e.target.closest('[data-del]');
    if (b && confirm(`Hapus akses ${b.dataset.del}?`)) ST.setAllowed(b.dataset.del, false);
  });
  $('accRekey').addEventListener('click', () => {
    if (!confirm('Ganti kunci akses?\nSemua layar, HP & laptop share di jaringan harus dibuka ulang dengan link / QR baru.')) return;
    fetch('/api/app/rekey', { method: 'POST' }).then(r => r.json()).then(j => {
      if (j && j.ok) { ST.localKey = j.key; qlabRendered = ''; ST.toast('Kunci baru dibuat — bagikan ulang link dari Hubungkan HP'); }
      else ST.toast((j && j.error) || 'Gagal', 'err');
    });
  });

  function renderInfoBits() {
    if (!info) return;
    const drop = $('drop').querySelector('span');
    drop.textContent = info.cloud
      ? `PDF, gambar & lirik .txt (maks ${ST.cloudMaxMb} MB per file). Word / Excel / PowerPoint: simpan sebagai PDF dulu, lalu upload PDF-nya.`
      : info.converter
      ? `PDF · PowerPoint · Word · Excel · gambar · lirik .txt  (konversi Office: ${info.converter})`
      : 'PDF, gambar & lirik .txt langsung tampil. Word / Excel / PowerPoint: simpan sebagai PDF dulu, atau pasang LibreOffice (gratis) untuk konversi otomatis.';
    renderQlab();
  }
})();
