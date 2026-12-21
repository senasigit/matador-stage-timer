/*!
 * Stage Timer — Controller FOH (time keeper & show director).
 */
(function () {
  'use strict';

  const C = window.STCore;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name, fill) => `<svg class="ic${fill ? ' fill' : ''}"><use href="#i-${name}"/></svg>`;
  const act = (a, p) => ST.send(a, p);
  const fmt = s => C.formatDur(s, s >= 3600);

  let S = null;
  let info = null;
  let msgColor = 'white';
  let draggingBright = false;
  let selectedIp = '';

  ST.from = 'FOH';
  ST.connect('controller');

  function loadInfo() {
    return ST.ready.then(mode => {
      if (mode === 'cloud') return { cloud: true, ips: [], port: '', oscPort: '', pin: false, converter: '' };
      return fetch('/api/info', { cache: 'no-store' }).then(r => r.json());
    }).then(j => {
      info = j;
      renderInfoBits();
      return j;
    }).catch(() => null);
  }
  loadInfo();

  ST.onStatus(ok => {
    const c = $('conn');
    c.querySelector('.dot').className = 'dot' + (ok ? ' ok' : '');
    c.querySelector('span').textContent = ok ? 'Terhubung' : 'Terputus — menyambung ulang…';
  });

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
    if (mode === 'cloud') $('fileIn').setAttribute('accept', '.pdf,.png,.jpg,.jpeg,.webp,.gif');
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
    renderBridgeStatus();
  }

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
  function renderRows() {
    const key = JSON.stringify([S.rundown, S.currentId, S.timer.running]);
    if (key === rowsKey) return;
    rowsKey = key;
    const ol = $('rows');
    if (!S.rundown.length) {
      ol.innerHTML = '<li class="empty">Belum ada timer.<br>Klik <b>Tambah timer</b> untuk membuat rundown.</li>';
    } else {
      ol.innerHTML = S.rundown.map((t, i) => {
        const active = t.id === S.currentId;
        const running = active && S.timer.running;
        const sub = [t.speaker, modeText(t)].filter(Boolean).join(' · ');
        return `<li class="row${active ? ' active' : ''}${running ? ' running' : ''}" data-id="${esc(t.id)}">
          <span class="num">${i + 1}</span>
          <div class="ri"><div class="rt">${esc(t.title)}</div><div class="rs">${esc(sub)}</div></div>
          <span class="rd"${active ? ' id="activeDur"' : ''}>${durLabel(t)}</span>
          <div class="ra">
            <button class="ib go${running ? ' pausing' : ''}" data-row="go" title="${running ? 'Jeda' : (active ? 'Mulai' : 'Mulai timer ini dari awal')}" aria-label="${running ? 'Jeda' : 'Mulai'}">${icon(running ? 'pause' : 'play', true)}</button>
            <button class="ib" data-row="edit" title="Edit" aria-label="Edit">${icon('edit')}</button>
            <span class="mv"><button class="ib" data-row="up" title="Pindah ke atas" aria-label="Pindah ke atas">${icon('up')}</button><button class="ib" data-row="down" title="Pindah ke bawah" aria-label="Pindah ke bawah">${icon('down')}</button></span>
          </div>
        </li>`;
      }).join('');
    }
    const total = S.rundown.reduce((a, t) => a + (t.mode === 'tod' ? 0 : t.duration), 0);
    $('rundownFoot').innerHTML = `<span>${S.rundown.length} timer</span><span>Total durasi <b>${C.formatDur(total, total >= 3600)}</b></span>`;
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
    else if (k === 'edit') openTimer(id);
    else act('timer_move', { id, dir: k === 'up' ? -1 : 1 });
    b.blur();
  });
  $('rows').addEventListener('dblclick', e => {
    const li = e.target.closest('.row');
    if (li && !e.target.closest('[data-row]')) openTimer(li.dataset.id);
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
  document.querySelectorAll('[data-disp]').forEach(cb => cb.addEventListener('change', () => act('display', { [cb.dataset.disp]: cb.checked })));

  function renderScreen() {
    const d = S.display;
    $('segTheme').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === d.theme));
    if (!draggingBright) { bright.value = d.brightness; $('brightVal').textContent = d.brightness + '%'; }
    $('tBlackout').classList.toggle('on', !!d.blackout);
    $('tOnAir').classList.toggle('on', !!d.onAir);
    $('tClock').classList.toggle('on', d.view === 'clock');
    document.querySelectorAll('[data-disp]').forEach(cb => { cb.checked = !!d[cb.dataset.disp]; });
  }

  // ───────── Dokumen & presentasi ─────────
  const metaAsked = {};
  let thumbKey = '';

  function ftype(name) {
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
      const [cls, label] = ftype(d.name);
      const active = cur && cur.id === d.id;
      const onair = active && m.visible;
      let meta;
      if (d.status === 'converting') meta = '<div class="dm busy">Mengonversi ke PDF…</div>';
      else if (d.status === 'error') meta = `<div class="dm err">${esc(d.error || 'Gagal diproses')}</div>`;
      else meta = `<div class="dm">${d.kind === 'image' ? 'Gambar' : (d.pages ? d.pages + ' halaman' : 'PDF')} · ${sizeText(d.size)}</div>`;
      const showBtn = d.status === 'ready'
        ? (onair ? '<button class="btn sm on red" data-d="hide">Di layar</button>' : '<button class="btn sm" data-d="show">Tampilkan</button>')
        : '';
      return `<li class="doc-item${active ? ' active' : ''}${onair ? ' onair' : ''}" data-id="${esc(d.id)}" title="Klik untuk memilih">
        <span class="ftype ${cls}">${label}</span>
        <div><div class="dn">${esc(d.name)}</div>${meta}</div>
        <div class="da">${showBtn}<button class="ib" data-d="del" title="Hapus" aria-label="Hapus">${icon('trash')}</button></div>
      </li>`;
    }).join('');

    // Hitung jumlah halaman PDF sekali (dibaca di browser dengan PDF.js).
    list.forEach(d => {
      if (d.status === 'ready' && d.kind === 'pdf' && !d.pages && !metaAsked[d.id] && window.STDoc) {
        metaAsked[d.id] = true;
        ST.docUrl(d).then(url => STDoc.pageCount(url)).then(n => ST.send('doc_meta', { id: d.id, pages: n }, { silent: true }), () => { metaAsked[d.id] = false; });
      }
    });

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
    const key = [doc.id, page, doc.pages].join(':');
    if (key === thumbKey) return;
    thumbKey = key;
    if (doc.status !== 'ready') return;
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
    else if (b.dataset.d === 'del' && confirm(`Hapus "${doc ? doc.name : 'dokumen'}" dari daftar?`)) act('doc_delete', { id });
  });

  // Upload (tombol & tarik-lepas)
  const MAX = 300 * 1024 * 1024;
  let uploading = Promise.resolve();
  function uploadFiles(files) {
    files.forEach(f => { uploading = uploading.then(() => uploadOne(f)); });
  }
  function uploadOne(file) {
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
    setText('hdrClock', C.formatClock(now, tz, d.hour12, true));
    setText('hdrTz', C.tzLabel(tz));

    const v = C.computeView(S, now, tz);
    const t = v.timer;
    setText('nowTitle', t ? t.title : 'Belum ada timer');
    setText('nowSpeaker', t && t.speaker ? t.speaker : '');
    setText('nowPos', t ? `Timer ${v.index + 1} / ${v.count}` : '');
    setText('nowTime', v.text);
    $('nowTime').className = 'now-time ph-' + v.phase;
    const bar = $('nowBar');
    bar.style.width = v.progress == null ? (v.live ? '100%' : '0') : (v.progress * 100).toFixed(1) + '%';
    bar.className = 'ph-' + v.phase;

    let badge = 'SIAP', bcls = '';
    if (!t) badge = 'KOSONG';
    else if (v.live) { badge = 'LIVE · SAMPAI PUKUL ' + (t.target || ''); bcls = 'live'; }
    else if (v.phase === 'over' && (v.running || v.elapsed > 0)) { badge = 'LEWAT WAKTU'; bcls = 'over'; }
    else if (v.running) { badge = 'BERJALAN'; bcls = 'run'; }
    else if (v.elapsed > 0) { badge = 'JEDA'; bcls = 'pause'; }
    setText('nowState', badge);
    $('nowState').className = 'badge ' + bcls;

    // Perkiraan selesai segmen & akhir show
    let end = null;
    if (t) end = t.mode === 'up' && !v.total ? now : v.endsAt;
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
    setText('nowNext', v.next ? v.next.title : '—');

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
      case 'm': case 'M': msgText.focus(); break;
      case 'Escape': act('message_hide'); break;
      case 'PageDown': act('doc_next'); break;
      case 'PageUp': act('doc_prev'); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  });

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
      : { title: 'Segmen ' + (S.rundown.length + 1), speaker: '', mode: 'down', duration: 300, target: '', yellow: 60, red: 15 };
    if (!t) return;
    $('dlgTimerTitle').textContent = id ? 'Edit timer' : 'Timer baru';
    F('title').value = t.title;
    F('speaker').value = t.speaker || '';
    setMode(t.mode);
    F('duration').value = t.mode === 'up' && !t.duration ? '' : C.formatDur(t.duration, t.duration >= 3600);
    F('target').value = t.target || '';
    F('yellow').value = C.formatDur(t.yellow);
    F('red').value = C.formatDur(t.red);
    $('btnDelete').hidden = !id;
    $('dlgTimer').showModal();
    setTimeout(() => F('title').select(), 30);
  }
  $('btnAdd').addEventListener('click', () => openTimer(null));

  form.addEventListener('submit', e => {
    e.preventDefault();
    const data = { title: F('title').value.trim() || 'Tanpa judul', speaker: F('speaker').value.trim(), mode: editMode };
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
        'Link <b>Remote HP</b> &amp; <b>Controller</b> memuat kunci kontrol, jadi bagikan hanya ke kru. Link <b>Layar</b> hanya bisa melihat. ' +
        `Ruang: <b>${esc(ST.room.id)}</b>`;
      [['Hp', ST.link('/hp', true)], ['Display', ST.link('/display', false)], ['Ctrl', ST.link('/controller', true)]].forEach(([k, url]) => {
        $('url' + k).textContent = url;
        try { $('qr' + k).innerHTML = QR.svg(url); } catch (e) { $('qr' + k).textContent = ''; }
      });
      return;
    }
    if (!info) { loadInfo().then(j => { if (j) renderConnect(); }); return; }
    const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
    const pick = $('ipPick');
    pick.hidden = !(local && info.ips.length > 1);
    if (!pick.hidden) {
      const sel = $('ipSelect');
      if (sel.options.length !== info.ips.length) sel.innerHTML = info.ips.map(ip => `<option>${esc(ip)}</option>`).join('');
      sel.value = selectedIp || info.ips[0];
    }
    const base = ST.baseUrl(info, local ? (selectedIp || info.ips[0]) : '');
    [['Hp', '/hp'], ['Display', '/display'], ['Ctrl', '/controller']].forEach(([k, p]) => {
      const url = base + p;
      $('url' + k).textContent = url;
      try { $('qr' + k).innerHTML = QR.svg(url); } catch (e) { $('qr' + k).textContent = ''; }
    });
    if (local && !info.ips.length) ST.toast('Komputer ini belum tersambung ke jaringan Wi-Fi/LAN', 'err');
  }
  $('btnConnect').addEventListener('click', () => { renderConnect(); $('dlgConnect').showModal(); });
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

  function fillSettings() {
    const d = S.display;
    $('setBrand').value = d.brand || '';
    $('setH12').value = d.hour12 ? '1' : '0';
    const here = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return ''; } })();
    const opts = [['', S.cloud ? 'Otomatis — ikut zona waktu tiap perangkat'
      : `Otomatis — ikut komputer server (${S.serverTz || 'lokal'}${C.tzLabel(S.serverTz) ? ' · ' + C.tzLabel(S.serverTz) : ''})`]];
    if (here && here !== S.serverTz && !TZS.some(z => z[0] === here)) opts.push([here, 'Lokasi laptop ini — ' + here]);
    $('setTz').innerHTML = opts.concat(TZS).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    $('setTz').value = d.timezone || '';
    $('setPresets').value = S.presets.join('\n');
    $('setRemote').checked = d.remoteControl !== false;
    $('stEnabled').checked = S.bridge.enabled;
    $('stRoom').value = S.bridge.roomId || '';
    $('stKey').value = '';
    $('stCloudNote').hidden = !S.cloud;
    ['stEnabled', 'stRoom', 'stKey', 'stTest', 'stSave'].forEach(id => { $(id).disabled = !!S.cloud; });
    $('stKey').placeholder = S.bridge.apiKeySet ? '•••••• tersimpan (isi untuk mengganti)' : 'tempel API key';
    renderBridgeStatus();
    renderQlab();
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
      act('display', {
        brand: $('setBrand').value.trim(),
        hour12: $('setH12').value === '1',
        timezone: $('setTz').value,
        remoteControl: $('setRemote').checked,
      }),
      act('presets', { list: $('setPresets').value.split('\n') }),
    ]).then(r => { if (r.every(x => x && x.ok)) { ST.toast('Pengaturan disimpan'); $('dlgSettings').close(); } });
  });

  function bridgeParams() {
    const p = { enabled: $('stEnabled').checked, roomId: $('stRoom').value.trim() };
    if ($('stKey').value.trim()) p.apiKey = $('stKey').value.trim();
    return p;
  }
  $('stSave').addEventListener('click', () => {
    act('bridge', bridgeParams()).then(r => { if (r && r.ok) { $('stKey').value = ''; ST.toast('Integrasi disimpan'); } });
  });
  $('stTest').addEventListener('click', () => {
    act('bridge', bridgeParams()).then(r => { if (r && r.ok) { $('stKey').value = ''; act('bridge_test'); } });
  });
  function renderBridgeStatus() {
    if (!S) return;
    const b = S.bridge;
    const el = $('stStatus');
    const txt = b.statusText || (b.enabled ? 'Aktif' : 'Nonaktif');
    el.textContent = (b.status === 'ok' ? '✓ ' : b.status === 'error' ? '⚠ ' : '') + txt;
    el.className = 'st-status ' + (b.status || '');
    if ($('stKey') && document.activeElement !== $('stKey')) {
      $('stKey').placeholder = b.apiKeySet ? '•••••• tersimpan (isi untuk mengganti)' : 'tempel API key';
    }
  }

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
    ['/display/view clock', '/api/view?value=clock', 'Jam besar (clock) atau timer'],
    ['Dokumen & presentasi'],
    ['/doc/show 1', '/api/doc/show?index=1', 'Tampilkan dokumen nomor 1 (urutan di daftar)'],
    ['/doc/next', '/api/doc/next', 'Halaman / slide berikutnya'],
    ['/doc/prev', '/api/doc/prev', 'Halaman / slide sebelumnya'],
    ['/doc/page 5', '/api/doc/page?page=5', 'Lompat ke halaman 5'],
    ['/doc/hide', '/api/doc/hide', 'Kembali ke timer'],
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
    const key = ip + info.port + info.oscPort + info.pin;
    $('qIp').textContent = ip;
    $('qPort').textContent = info.oscPort;
    $('qCurl').textContent = `do shell script "curl -s 'http://127.0.0.1:${info.port}/api/start${pinQ ? '?' + pinQ : ''}'"`;
    $('qStatus').textContent = `${http}/api/status`;
    $('qlabIntro').innerHTML = `Server menerima <b>OSC lewat UDP</b> di <b>${esc(ip)}</b> port <b>${info.oscPort}</b>, dan <b>HTTP</b> di <b>${esc(http)}</b>.` +
      (info.pin ? ' <b>PIN aktif:</b> tambahkan <code>pin=PIN</code> pada setiap URL HTTP (OSC tidak perlu PIN).' : '');
    if (key === qlabRendered) return;
    qlabRendered = key;
    $('cmdTable').innerHTML = CMDS.map(r => {
      if (r.length === 1) return `<tr class="grp"><td colspan="3">${esc(r[0])}</td></tr>`;
      let url = http + r[1];
      if (pinQ) url += (url.includes('?') ? '&' : '?') + pinQ;
      return `<tr><td><code title="Klik untuk menyalin">${esc(r[0])}</code></td><td><code title="Klik untuk menyalin">${esc(url)}</code></td><td>${esc(r[2])}</td></tr>`;
    }).join('');
  }
  $('cmdTable').addEventListener('click', e => { const c = e.target.closest('code'); if (c) ST.copy(c.textContent); });
  $('qlabSteps').addEventListener('click', e => { const c = e.target.closest('#qUrl'); if (c) ST.copy(c.textContent); });

  function renderInfoBits() {
    if (!info) return;
    const drop = $('drop').querySelector('span');
    drop.textContent = info.cloud
      ? `PDF & gambar (maks ${ST.cloudMaxMb} MB per file). Word / Excel / PowerPoint: simpan sebagai PDF dulu, lalu upload PDF-nya.`
      : info.converter
      ? `PDF · PowerPoint · Word · Excel · gambar  (konversi Office: ${info.converter})`
      : 'PDF & gambar langsung tampil. Word / Excel / PowerPoint: simpan sebagai PDF dulu, atau pasang LibreOffice (gratis) untuk konversi otomatis.';
    renderQlab();
  }
})();
