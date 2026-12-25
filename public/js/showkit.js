/*!
 * Matador Show — alat show director, dipakai bersama oleh Stage Timer (controller) & Rundown & Produksi.
 * Batalkan (Ctrl/⌘+Z), peringatan layar panggung terputus, kunci show, cadangan otomatis,
 * library show, impor Excel / Google Sheets, ekspor Excel / PDF, dan laporan show.
 * Setiap bagian hanya aktif bila elemennya ada di halaman.
 */
(function () {
  'use strict';

  const C = window.STCore, E = window.STEngine, I = window.STImport, X = window.STSheet;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = v => JSON.parse(JSON.stringify(v));
  const fmt = s => C.formatDur(s, s >= 3600);
  const on = (id, ev, fn) => { const e = $(id); if (e) e.addEventListener(ev, fn); };
  const panelOpen = () => !!$('showList'); // halaman Rundown & Produksi
  let S = null;

  // ───────── Jam: waktu dinding sesuai zona lokasi ─────────
  const off = () => (S ? C.clockOffset(S) : 0);
  const clock = (ms, sec) => (ms ? C.formatClock(ms + off(), ST.tz(), S && S.display.hour12, !!sec) : '--:--');
  const signed = sec => (sec < 0 ? '−' : '+') + fmt(Math.abs(sec));
  function dateText(ms) {
    try { return new Date(ms + off()).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: ST.tz() || undefined }); } catch (e) { return ''; }
  }

  // ═════════════════════════ Batalkan (undo) ═════════════════════════
  // kind: timer = hanya posisi & waktu timer · rundown = rundown + timer · edit = rundown saja
  const UNDO = {
    add: ['timer', 'Waktu ditambah'], sub: ['timer', 'Waktu dikurangi'], reset: ['timer', 'Timer diulang'],
    next: ['timer', 'Pindah ke timer berikutnya'], prev: ['timer', 'Pindah ke timer sebelumnya'],
    load: ['timer', 'Pindah timer'], go: ['timer', 'Pindah timer'],
    set: ['rundown', 'Durasi diubah'], timer_delete: ['rundown', 'Timer dihapus'],
    rundown_import: ['rundown', 'Rundown diimpor'], show_open: ['rundown', 'Show dibuka'], restore: ['rundown', 'Rundown dipulihkan'],
    timer_add: ['edit', 'Timer ditambahkan'], timer_update: ['edit', 'Timer diubah'], timer_move: ['edit', 'Urutan diubah']
  };
  const SNACK = ['timer_delete', 'reset', 'rundown_import', 'show_open', 'restore', 'load', 'go'];
  const stack = [];
  let snackTimer = null;

  function act(a, p) {
    const name = E.normalizeAction(a);
    const u = S && UNDO[name];
    const before = u ? { rundown: clone(S.rundown), currentId: S.currentId, timer: Object.assign({}, S.timer), plan: Object.assign({}, S.plan) } : null;
    const quiet = name === 'reset' && S && !S.timer.running && !S.timer.elapsed && !S.timer.adjust;
    return ST.send(a, p).then(r => {
      if (r && r.ok && before && !quiet) {
        stack.push({ kind: u[0], label: u[1], snap: before });
        if (stack.length > 40) stack.shift();
        if (SNACK.indexOf(name) >= 0) snack(u[1]);
      }
      return r;
    });
  }
  function snack(text) {
    $('snackText').textContent = text;
    $('snack').hidden = false;
    clearTimeout(snackTimer);
    snackTimer = setTimeout(() => { $('snack').hidden = true; }, 8000);
  }
  function undo() {
    const u = stack.pop();
    $('snack').hidden = true;
    if (!u) { ST.toast('Tidak ada yang bisa dibatalkan'); return; }
    const s = u.snap;
    const p = u.kind === 'timer' ? ['restore_timer', { currentId: s.currentId, timer: s.timer }]
      : ['restore', u.kind === 'rundown' ? { rundown: s.rundown, currentId: s.currentId, timer: s.timer, plan: s.plan } : { rundown: s.rundown, plan: s.plan }];
    ST.send(p[0], p[1]).then(r => { if (r && r.ok) ST.toast('Dibatalkan: ' + u.label); });
  }
  on('snackUndo', 'click', undo);
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || String(e.key).toLowerCase() !== 'z') return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    undo();
  });

  // ═════════════════════════ Peringatan: layar panggung terputus ═════════════════════════
  let dispSeen = false, alertWait = null, alertOn = false, beepTimer = null, audio = null;
  document.addEventListener('pointerdown', () => {
    if (!audio && (window.AudioContext || window.webkitAudioContext)) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* abaikan */ } }
    if (audio && audio.state === 'suspended') audio.resume();
  }, true);
  function beep() {
    if (!audio) return;
    const t0 = audio.currentTime;
    [0, 0.28, 0.56].forEach(dt => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'square'; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(0.18, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.2);
      o.connect(g); g.connect(audio.destination);
      o.start(t0 + dt); o.stop(t0 + dt + 0.22);
    });
  }
  function stageCheck() {
    if (!$('stageAlert')) return;
    const n = S.clients ? S.clients.display || 0 : 0;
    if (n > 0) {
      clearTimeout(alertWait); alertWait = null;
      if (alertOn) { stageAlert(false); ST.toast('Layar panggung tersambung lagi'); }
      dispSeen = true;
      return;
    }
    if (dispSeen && !alertWait && !alertOn && ST.connected) alertWait = setTimeout(() => { alertWait = null; if (S.clients.display === 0 && ST.connected) stageAlert(true); }, 4000);
  }
  function stageAlert(on) {
    alertOn = on;
    $('stageAlert').hidden = !on;
    clearInterval(beepTimer);
    if (on) { beep(); beepTimer = setInterval(beep, 20000); }
  }
  on('stageAlertOk', 'click', () => { stageAlert(false); dispSeen = false; });
  on('stageAlertOpen', 'click', () => $('openDisplay').click());

  // ═════════════════════════ Kunci show ═════════════════════════
  function renderLock() {
    const L = !!(S.plan && S.plan.locked), b = $('btnLock');
    document.body.classList.toggle('locked', L);
    if (!b) return;
    document.body.classList.toggle('locked', L);
    b.classList.toggle('on', L);
    b.querySelector('use').setAttribute('href', L ? '#i-lock' : '#i-unlock');
    b.title = L ? 'Show terkunci — klik untuk membuka kunci' : 'Kunci show — rundown & dokumen tidak bisa diubah / dihapus (timer, pesan & layar tetap bisa)';
    if ($('btnAdd')) $('btnAdd').disabled = L;
    if ($('planName')) $('planName').textContent = S.plan && S.plan.name ? '· ' + S.plan.name : '';
  }
  on('btnLock', 'click', () => {
    const L = S.plan.locked;
    if (L && !confirm('Buka kunci show?\nRundown & dokumen bisa diubah lagi.')) return;
    ST.send('lock', { on: !L }).then(r => { if (r && r.ok) ST.toast(L ? 'Kunci show dibuka' : 'Show dikunci — rundown & dokumen aman dari salah klik'); });
  });

  // ═════════════════════════ Cadangan otomatis (di perangkat ini) ═════════════════════════
  const BAK_MAX = 30;
  let bakKey = '', bakTimer = null, bakLast = '';
  const sigOf = s => JSON.stringify([s.rundown, { name: s.plan.name, start: s.plan.start, end: s.plan.end }]);
  function bakList() { try { return JSON.parse(localStorage.getItem(bakKey) || '[]') || []; } catch (e) { return []; } }
  function bakWrite(list) {
    while (list.length) {
      try { localStorage.setItem(bakKey, JSON.stringify(list)); return true; } catch (e) { list.pop(); }
    }
    return false;
  }
  function backup(force) {
    if (!S || !bakKey) return;
    const sig = sigOf(S), list = bakList();
    if (!force && list[0] && list[0].sig === sig) { bakLast = sig; return; }
    const total = S.rundown.reduce((a, t) => a + (t.mode === 'tod' ? 0 : t.duration), 0);
    list.unshift({ at: Date.now(), sig, name: S.plan.name, n: S.rundown.length, total, rundown: clone(S.rundown), plan: { name: S.plan.name, start: S.plan.start, end: S.plan.end } });
    bakWrite(list.slice(0, BAK_MAX));
    bakLast = sig;
    if ($('bakList')) renderBackups();
  }
  function bakWatch() {
    if (!bakKey) bakKey = 'st_bak_' + (ST.mode === 'cloud' ? (ST.room && ST.room.id) || 'web' : 'local');
    const sig = sigOf(S);
    if (sig === bakLast) return;
    if (!bakLast) { backup(false); return; }  // versi saat controller dibuka
    clearTimeout(bakTimer);
    bakTimer = setTimeout(() => backup(false), 6000);
  }
  window.addEventListener('pagehide', () => { if (bakTimer && S && sigOf(S) !== bakLast) backup(false); });
  function renderBackups() {
    const list = bakList(), cur = S ? sigOf(S) : '';
    $('bakList').innerHTML = list.length ? list.map((b, i) => `<li>
        <div class="li-main"><b>${esc(dateText(b.at))} · ${esc(new Date(b.at).toLocaleTimeString('id-ID'))}</b>
        <span>${b.n} timer · ${fmt(b.total || 0)}${b.name ? ' · ' + esc(b.name) : ''}${b.sig === cur ? ' · <em>sama dengan sekarang</em>' : ''}</span></div>
        <button class="btn sm" data-bak="${i}"${b.sig === cur ? ' disabled' : ''}>Pulihkan</button></li>`).join('')
      : '<li class="empty">Belum ada cadangan.</li>';
  }
  on('bakList', 'click', e => {
    const b = e.target.closest('[data-bak]');
    if (!b) return;
    const x = bakList()[+b.dataset.bak];
    if (!x || !confirm(`Kembalikan rundown ke versi ${new Date(x.at).toLocaleTimeString('id-ID')} (${x.n} timer)?\nRundown sekarang diganti — bisa dibatalkan dengan Ctrl/⌘+Z.`)) return;
    act('restore', { rundown: x.rundown, plan: x.plan }).then(r => { if (r && r.ok) ST.toast('Rundown dipulihkan'); });
  });
  on('bakNow', 'click', () => { backup(true); ST.toast('Rundown dicadangkan'); });

  // ═════════════════════════ Dialog Show ═════════════════════════
  function showTab(tab) {
    if (!$('showTabs')) return;
    try { sessionStorage.setItem('st_ptab_prod', tab); } catch (e) { /* abaikan */ }
    $('showTabs').querySelectorAll('[data-stab]').forEach(b => b.classList.toggle('on', b.dataset.stab === tab));
    document.querySelectorAll('[data-spane]').forEach(p => { p.hidden = p.dataset.spane !== tab; });
    if (tab === 'report') renderReport();
    if (tab === 'backup') renderBackups();
    if (window.STProd) STProd.onTab(tab);
  }
  on('showTabs', 'click', e => { const b = e.target.closest('[data-stab]'); if (b) showTab(b.dataset.stab); });
  let planSig = null;
  // Isi kolom rencana dari state — juga saat berubah dari perangkat lain / impor (kecuali sedang diketik)
  function fillPlan(force) {
    if (!$('planNameIn')) return;
    const sig = JSON.stringify([S.plan.name, S.plan.start, S.plan.end]);
    if (!force && sig === planSig) return;
    const box = $('planNameIn').closest('section');
    if (!force && box && box.contains(document.activeElement) && /INPUT/.test(document.activeElement.tagName)) return;
    planSig = sig;
    $('planNameIn').value = S.plan.name || '';
    $('planStart').value = S.plan.start || '';
    $('planEnd').value = S.plan.end || '';
  }
  const planInput = () => ({ name: $('planNameIn').value.trim(), start: $('planStart').value, end: $('planEnd').value });
  on('planSave', 'click', () => act('plan', planInput()).then(r => { if (r && r.ok) ST.toast('Rencana show disimpan'); }));
  on('showSave', 'click', () => {
    const p = planInput();
    if (!p.name) { ST.toast('Isi nama show dulu, mis. "Matador Episode 12"', 'err'); $('planNameIn').focus(); return; }
    const exists = S.shows.some(x => x.name.toLowerCase() === p.name.toLowerCase());
    if (exists && !confirm(`Show "${p.name}" sudah ada di library. Timpa dengan rundown sekarang?`)) return;
    act('plan', p).then(r => r && r.ok && act('show_save', { name: p.name })).then(r => { if (r && r.ok) ST.toast(r.data && r.data.updated ? 'Show diperbarui di library' : 'Show disimpan ke library'); });
  });
  function renderShows() {
    const L = S.shows || [];
    $('showList').innerHTML = L.length ? L.map(x => {
      const total = x.rundown.reduce((a, t) => a + (t.mode === 'tod' ? 0 : t.duration), 0);
      const cur = x.name === S.plan.name;
      return `<li${cur ? ' class="cur"' : ''}><div class="li-main"><b>${esc(x.name)}</b>
        <span>${x.rundown.length} timer · ${fmt(total)}${x.plan.start ? ' · mulai ' + esc(x.plan.start) : ''}${x.plan.end ? ' · batas ' + esc(x.plan.end) : ''} · disimpan ${esc(dateText(x.at))}</span></div>
        <button class="btn sm" data-show="open" data-id="${esc(x.id)}">Buka</button>
        <button class="btn sm icon ghost" data-show="del" data-id="${esc(x.id)}" title="Hapus dari library" aria-label="Hapus"><svg class="ic"><use href="#i-trash"/></svg></button></li>`;
    }).join('') : '<li class="empty">Belum ada show tersimpan. Isi nama show lalu klik <b>Simpan ke library</b>.</li>';
  }
  on('showList', 'click', e => {
    const b = e.target.closest('[data-show]');
    if (!b) return;
    const x = S.shows.find(s => s.id === b.dataset.id);
    if (!x) return;
    if (b.dataset.show === 'del') {
      if (confirm(`Hapus "${x.name}" dari library?`)) act('show_delete', { id: x.id });
      return;
    }
    if (!confirm(`Buka show "${x.name}"?\nRundown sekarang diganti (${S.rundown.length} timer)${S.timer.running ? ' dan timer yang berjalan dihentikan' : ''}. Bisa dibatalkan dengan Ctrl/⌘+Z.`)) return;
    act('show_open', { id: x.id }).then(r => {
      if (!r || !r.ok) return;
      ST.toast(`Show "${x.name}" dibuka`);
      $('planNameIn').value = x.name; $('planStart').value = x.plan.start || ''; $('planEnd').value = x.plan.end || '';
    });
  });

  // ───────── Jam rencana tiap segmen (lihat schedule.js) ─────────
  const plannedTimes = (rd, plan) => window.STSchedule.plannedMinutes(rd, plan);
  const hm = m => window.STSchedule.hm(m);

  // ═════════════════════════ Ekspor rundown ═════════════════════════
  const safeName = s => (String(s || 'rundown').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'rundown').slice(0, 60);
  const modeName = t => (t.mode === 'down' ? 'Hitung mundur' : t.mode === 'up' ? 'Hitung maju' : 'Sampai pukul ' + (t.target || ''));
  function rundownRows() {
    const at = plannedTimes(S.rundown, S.plan);
    return S.rundown.map((t, i) => [i + 1, hm(at[i]), t.title, t.speaker, t.pic, t.mode === 'tod' ? '→ ' + (t.target || '') : fmt(t.duration), modeName(t), t.notes]);
  }
  const RUN_HEAD = ['No', 'Jam', 'Segmen', 'Host / pengisi', 'PIC', 'Durasi', 'Jenis', 'Catatan / cue'];
  function planLine() {
    const total = S.rundown.reduce((a, t) => a + (t.mode === 'tod' ? 0 : t.duration), 0);
    return [S.rundown.length + ' segmen', 'total ' + fmt(total), S.plan.start ? 'mulai ' + S.plan.start : '', S.plan.end ? 'batas akhir ' + S.plan.end : ''].filter(Boolean).join(' · ');
  }
  on('expXlsx', 'click', () => {
    const title = S.plan.name || S.display.brand || 'Rundown';
    X.download(X.xlsx([{ name: 'Rundown', rows: [[title], [planLine()], [], RUN_HEAD].concat(rundownRows()), bold: [0, 3], freeze: 4, widths: [5, 8, 34, 20, 16, 10, 16, 48] }]), safeName(title) + '.xlsx');
  });
  function printHtml(title, sub, head, rows, extra) {
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(f);
    const d = f.contentDocument;
    d.open();
    d.write(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
      @page { size: A4 ${head.length > 6 ? 'landscape' : 'portrait'}; margin: 12mm; }
      body { font: 11px Arial, sans-serif; color: #111; } h1 { font-size: 18px; margin: 0 0 2px; } p { margin: 0 0 10px; color: #555; }
      table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #bbb; padding: 4px 6px; vertical-align: top; text-align: left; white-space: pre-wrap; }
      th { background: #eee; font-size: 10px; text-transform: uppercase; letter-spacing: .04em; } td.n { text-align: right; white-space: nowrap; }
      .over { color: #c00; font-weight: bold; } .under { color: #070; } .sum { margin: 10px 0; display: flex; flex-wrap: wrap; gap: 6px 18px; }
      .foot { margin-top: 10px; color: #777; font-size: 10px; }
    </style></head><body><h1>${esc(title)}</h1><p>${esc(sub)}</p>${extra || ''}<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
      rows.map(r => `<tr${r.cls ? ` class="${r.cls}"` : ''}>${r.map((c, i) => `<td${typeof c === 'number' || /^[−+]?\d+:\d\d/.test(String(c)) ? ' class="n"' : ''}${r.cells && r.cells[i] ? ` class="${r.cells[i]}"` : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')
    }</tbody></table><div class="foot">Dicetak ${esc(dateText(Date.now()))} ${esc(new Date().toLocaleTimeString('id-ID'))} · Stage Timer</div></body></html>`);
    d.close();
    setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { ST.toast('Tidak bisa membuka dialog cetak', 'err'); } setTimeout(() => f.remove(), 60000); }, 250);
  }
  on('expPdf', 'click', () => printHtml(S.plan.name || S.display.brand || 'Rundown', planLine(), RUN_HEAD, rundownRows()));
  on('expJson', 'click', () => {
    const data = { type: 'stage-timer-show', v: 1, name: S.plan.name, plan: { name: S.plan.name, start: S.plan.start, end: S.plan.end }, rundown: S.rundown };
    X.download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), safeName(S.plan.name || 'show') + '.json');
  });
  on('impJson', 'change', e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    file.text().then(t => {
      const j = JSON.parse(t);
      const rd = j && (j.rundown || (j.data && j.data.rundown));
      if (!Array.isArray(rd)) throw new Error('Bukan file show Stage Timer');
      if (!confirm(`Buka "${j.name || file.name}" (${rd.length} timer)?\nRundown sekarang diganti — bisa dibatalkan dengan Ctrl/⌘+Z.`)) return;
      return act('rundown_import', { items: rd, plan: j.plan || {}, mode: 'replace' }).then(r => {
        if (r && r.ok) { if (j.plan && j.plan.name) ST.send('plan', { name: j.plan.name }); ST.toast('File show dibuka'); showTab('rundown'); }
      });
    }).catch(err => ST.toast(err.message || 'File tidak bisa dibaca', 'err'));
  });

  // ═════════════════════════ Impor Excel / CSV / Google Sheets ═════════════════════════
  const imp = { sheets: [], sheet: 0, header: -1, map: [], off: {}, mode: 'replace', built: null };
  function loadSheets(sheets, label) {
    sheets = sheets.filter(s => s.rows.some(r => r.some(Boolean)));
    if (!sheets.length) { ST.toast('Tabel kosong', 'err'); return; }
    imp.sheets = sheets;
    imp.sheet = sheets.length > 1 ? I.pickSheet(sheets) : 0;
    $('impSheet').innerHTML = sheets.map((s, i) => `<option value="${i}">${esc(s.name)}</option>`).join('');
    $('impSheetWrap').hidden = sheets.length < 2;
    pickSheet(imp.sheet);
    if (label) ST.toast(label);
  }
  function pickSheet(i) {
    imp.sheet = i;
    $('impSheet').value = String(i);
    const rows = imp.sheets[i].rows;
    const g = I.guess(rows);
    imp.header = g.header; imp.map = g.map; imp.off = {};
    $('impHeader').innerHTML = '<option value="-1">Tanpa header</option>' +
      rows.slice(0, 25).map((r, k) => `<option value="${k}">Baris ${k + 1}: ${esc(r.filter(Boolean).join(' · ').slice(0, 60))}</option>`).join('');
    $('impHeader').value = String(imp.header);
    // "0:30" sebagai menit:detik bila semua durasi pendek & bentuknya m:ss
    $('impDurFmt').value = 'hm';
    renderImport();
  }
  function renderImport() {
    const rows = imp.sheets[imp.sheet].rows;
    imp.built = I.build(rows, imp.header, imp.map, { durFormat: $('impDurFmt').value });
    const width = imp.map.length;
    const used = [];
    for (let c = 0; c < width; c++) if (imp.map[c] || rows.slice(imp.header + 1).some(r => r[c])) used.push(c);
    const opts = f => I.FIELDS.map(([v, l]) => `<option value="${v}"${v === f ? ' selected' : ''}>${l}</option>`).join('');
    let h = '<thead><tr><th></th>' + used.map(c => `<th><select data-col="${c}" class="${imp.map[c] ? 'on' : ''}">${opts(imp.map[c])}</select></th>`).join('') + '<th>Durasi</th></tr>';
    if (imp.header >= 0) h += '<tr class="lbl"><th></th>' + used.map(c => { const l = I.labelOf(rows, imp.header, c); return `<th title="${esc(l)}">${esc(l.length > 28 ? '…' + l.slice(-22) : l)}</th>`; }).join('') + '<th></th></tr>';
    h += '</thead><tbody>';
    const items = imp.built.items;
    h += items.map((it, k) => {
      const on = imp.off[it.row] === undefined ? it.use : !imp.off[it.row];
      const r = rows[it.row] || [];
      return `<tr class="${on ? '' : 'off'}"><td><input type="checkbox" data-row="${it.row}"${on ? ' checked' : ''} aria-label="Impor baris ${k + 1}"></td>` +
        used.map(c => `<td class="${imp.map[c] ? 'm' : ''}">${esc(r[c] || '')}</td>`).join('') +
        `<td class="m n${it.durGuess ? ' guess' : ''}" title="${it.durGuess ? 'Durasi tidak ditemukan — dipakai 5 menit, bisa diedit nanti' : ''}">${fmt(it.duration)}${it.durGuess ? ' ?' : ''}</td></tr>`;
    }).join('');
    if (!items.length) h += '<tr><td class="empty" colspan="' + (used.length + 2) + '">Tidak ada baris yang dikenali — pilih kolom <b>Judul segmen</b> di atas, atau ganti baris header.</td></tr>';
    $('impTable').innerHTML = h + '</tbody>';
    const n = chosen().length;
    const P = imp.built.plan;
    $('impPlanText').textContent = P.start || P.end ? `Atur jam mulai show ${P.start || '—'}${P.end ? ' & batas akhir ' + P.end : ''}` : 'Atur jam mulai & batas akhir show';
    $('impPlan').disabled = !(P.start || P.end);
    $('impGo').textContent = `Impor ${n} segmen`;
    $('impGo').disabled = !n;
    $('impWork').hidden = false;
  }
  function chosen() {
    return imp.built.items.filter(it => (imp.off[it.row] === undefined ? it.use : !imp.off[it.row]));
  }
  on('impTable', 'change', e => {
    const s = e.target.closest('select[data-col]');
    if (s) { imp.map[+s.dataset.col] = s.value; if (s.value && s.value !== 'notes') imp.map.forEach((f, c) => { if (c !== +s.dataset.col && f === s.value) imp.map[c] = ''; }); renderImport(); return; }
    const cb = e.target.closest('input[data-row]');
    if (cb) {
      imp.off[+cb.dataset.row] = !cb.checked;
      cb.closest('tr').classList.toggle('off', !cb.checked);
      const n = chosen().length;
      $('impGo').textContent = `Impor ${n} segmen`;
      $('impGo').disabled = !n;
    }
  });
  on('impSheet', 'change', e => pickSheet(+e.target.value));
  on('impHeader', 'change', e => { imp.header = +e.target.value; imp.map = I.mapFor(imp.sheets[imp.sheet].rows, imp.header); imp.off = {}; renderImport(); });
  on('impDurFmt', 'change', renderImport);
  on('impMode', 'click', e => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    imp.mode = b.dataset.v;
    $('impMode').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  });
  let pasteTimer = null;
  on('impPaste', 'input', () => {
    clearTimeout(pasteTimer);
    pasteTimer = setTimeout(() => {
      const t = $('impPaste').value;
      if (!t.trim()) return;
      if (/^https?:\/\/docs\.google\.com\/spreadsheets\//.test(t.trim())) { $('impLink').value = t.trim(); $('impPaste').value = ''; fetchSheet(); return; }
      loadSheets([{ name: 'Tempel', rows: X.parseText(t) }]);
    }, 250);
  });
  on('impFile', 'change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    X.read(f).then(r => loadSheets(r.sheets, `${f.name} dibaca`)).catch(err => ST.toast(err.message || 'File tidak bisa dibaca', 'err'));
  });
  function fetchSheet() {
    const link = $('impLink').value.trim();
    const m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(link);
    if (!m) { ST.toast('Link Google Sheets tidak valid', 'err'); return; }
    const gid = (/[#&?]gid=(\d+)/.exec(link) || [])[1];
    const base = 'https://docs.google.com/spreadsheets/d/' + m[1];
    const btn = $('impLinkGo');
    btn.disabled = true; btn.textContent = 'Mengambil…';
    const viaCsv = () => fetch(base + '/gviz/tq?tqx=out:csv' + (gid ? '&gid=' + gid : '')).then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(t => {
      if (/^\s*<!DOCTYPE|<html/i.test(t)) throw new Error('Sheet tidak publik');
      loadSheets([{ name: 'Google Sheets', rows: X.parseText(t) }], 'Sheet diambil');
    });
    // .xlsx = semua sheet sekaligus (pilih sheet di daftar); CSV hanya satu sheet
    const p = typeof DecompressionStream !== 'undefined' && !gid
      ? fetch(base + '/export?format=xlsx').then(r => {
        if (!r.ok || /html/.test(r.headers.get('content-type') || '')) throw new Error('Sheet tidak publik');
        return r.arrayBuffer();
      }).then(X.readXlsx).then(r => loadSheets(r.sheets, `${r.sheets.length} sheet diambil — pilih sheet rundown di atas tabel`)).catch(viaCsv)
      : viaCsv();
    p.catch(() => ST.toast('Tidak bisa mengambil sheet. Pastikan berbagi: "Siapa saja yang memiliki link" → Viewer, atau copy-paste tabelnya.', 'err'))
      .then(() => { btn.disabled = false; btn.textContent = 'Ambil'; });
  }
  on('impLinkGo', 'click', fetchSheet);
  on('impLink', 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); fetchSheet(); } });
  on('impGo', 'click', () => {
    const items = chosen().map(it => ({ title: it.title, speaker: it.speaker, pic: it.pic, notes: it.notes, start: it.start, mode: 'down', duration: it.duration, yellow: Math.min(60, Math.floor(it.duration / 5)), red: Math.min(15, Math.floor(it.duration / 10)) }));
    if (!items.length) return;
    const replace = imp.mode === 'replace';
    if (replace && !confirm(`Ganti rundown sekarang (${S.rundown.length} timer) dengan ${items.length} segmen hasil impor?${S.timer.running ? '\nTimer yang berjalan akan dihentikan.' : ''}\nBisa dibatalkan dengan Ctrl/⌘+Z.`)) return;
    const P = imp.built.plan;
    act('rundown_import', { items, mode: imp.mode, plan: $('impPlan').checked && !$('impPlan').disabled ? { start: P.start, end: P.end } : null }).then(r => {
      if (!r || !r.ok) return;
      ST.toast(`${items.length} segmen diimpor`);
      showTab('rundown');
      $('impWork').hidden = true; $('impPaste').value = ''; imp.sheets = [];
    });
  });

  // ═════════════════════════ Laporan show ═════════════════════════
  function reportData() {
    const now = ST.now(), items = (S.report && S.report.items) || [];
    const rows = items.map((x, i) => {
      const live = !x.end;
      const actual = Math.round((x.run + (live && x.id === S.currentId ? E.segEl(S.timer, now) : 0)) / 1000);
      const planned = x.mode === 'tod' ? 0 : x.planned;
      return { i, x, live, actual, planned, diff: planned ? actual - planned : null };
    });
    const first = items[0], last = items[items.length - 1];
    const end = last ? (last.end || now) : 0;
    const sumP = rows.reduce((a, r) => a + r.planned, 0), sumA = rows.reduce((a, r) => a + r.actual, 0);
    const late = first && S.plan.start ? Math.round((first.start - C.todTarget(S.plan.start, ST.tz(), first.start + off()) + off()) / 1000) : null;
    const curfew = last && S.plan.end ? Math.round((end - C.todTarget(S.plan.end, ST.tz(), end + off()) + off()) / 1000) : null;
    return { rows, first, last, end, sumP, sumA, late, curfew, overN: rows.filter(r => r.diff > 0).length };
  }
  function renderReport() {
    const R = reportData();
    if (!R.rows.length) {
      $('repSum').innerHTML = '<p class="note">Laporan terisi <b>otomatis</b> setiap kali segmen dimulai: jam mulai & selesai, durasi rencana vs aktual, dan selisihnya. Mulai timer untuk mencatat.</p>';
      $('repTable').innerHTML = '';
      return;
    }
    const stat = (k, v, cls) => `<div><dt>${k}</dt><dd${cls ? ` class="${cls}"` : ''}>${v}</dd></div>`;
    $('repSum').innerHTML = '<dl class="rep-stats">' +
      stat('Mulai', clock(R.first.start) + (R.late != null ? ` <small class="${R.late > 60 ? 'over' : 'under'}">${R.late > 60 ? 'telat ' + fmt(R.late) : 'tepat'}</small>` : '')) +
      stat('Selesai', R.last.end ? clock(R.end) : 'berjalan…') +
      stat('Rencana', fmt(R.sumP)) +
      stat('Aktual', fmt(R.sumA)) +
      stat('Selisih', signed(R.sumA - R.sumP), R.sumA - R.sumP > 0 ? 'over' : 'under') +
      (R.curfew != null ? stat('Batas akhir ' + esc(S.plan.end), R.curfew > 0 ? 'lewat ' + fmt(R.curfew) : 'aman', R.curfew > 0 ? 'over' : 'under') : '') +
      '</dl>';
    $('repTable').innerHTML = '<thead><tr><th>#</th><th>Segmen</th><th>Mulai</th><th>Selesai</th><th>Rencana</th><th>Aktual</th><th>Selisih</th></tr></thead><tbody>' +
      R.rows.map(r => `<tr class="${r.live ? 'live' : ''}"><td>${r.i + 1}</td><td>${esc(r.x.title)}${r.x.adj ? ` <small>(waktu ${signed(r.x.adj)})</small>` : ''}</td>
        <td>${clock(r.x.start, true)}</td><td>${r.live ? '<em>berjalan</em>' : clock(r.x.end, true)}</td><td class="n">${r.planned ? fmt(r.planned) : '—'}</td>
        <td class="n">${fmt(r.actual)}</td><td class="n ${r.diff > 0 ? 'over' : r.diff < 0 ? 'under' : ''}">${r.diff == null ? '—' : signed(r.diff)}</td></tr>`).join('') + '</tbody>';
  }
  setInterval(() => { if (S && panelOpen() && !document.querySelector('[data-spane=report]').hidden) renderReport(); }, 1000);
  const REP_HEAD = ['#', 'Segmen', 'Mulai', 'Selesai', 'Rencana', 'Aktual', 'Selisih'];
  function reportRows(R) {
    return R.rows.map(r => {
      const row = [r.i + 1, r.x.title + (r.x.adj ? ` (waktu ${signed(r.x.adj)})` : ''), clock(r.x.start, true), r.live ? 'berjalan' : clock(r.x.end, true),
        r.planned ? fmt(r.planned) : '—', fmt(r.actual), r.diff == null ? '—' : signed(r.diff)];
      row.cells = [0, 0, 0, 0, 0, 0, r.diff > 0 ? 'over' : r.diff < 0 ? 'under' : ''];
      return row;
    });
  }
  function reportSummary(R) {
    return [['Mulai', clock(R.first.start) + (R.late != null ? (R.late > 60 ? ` (telat ${fmt(R.late)})` : ' (tepat)') : '')], ['Selesai', R.last.end ? clock(R.end) : 'berjalan'],
      ['Total rencana', fmt(R.sumP)], ['Total aktual', fmt(R.sumA)], ['Selisih', signed(R.sumA - R.sumP)], ['Segmen lewat waktu', String(R.overN)]]
      .concat(R.curfew != null ? [['Batas akhir ' + S.plan.end, R.curfew > 0 ? 'lewat ' + fmt(R.curfew) : 'aman']] : []);
  }
  function repTitle() { return 'Laporan show — ' + (S.plan.name || S.display.brand || 'Stage Timer'); }
  on('repXlsx', 'click', () => {
    const R = reportData();
    if (!R.rows.length) { ST.toast('Laporan masih kosong', 'err'); return; }
    const sum = reportSummary(R);
    const rows = [[repTitle()], [dateText(R.first.start)], []].concat(sum, [[]], [REP_HEAD], reportRows(R).map(r => r.slice()));
    X.download(X.xlsx([{ name: 'Laporan', rows, bold: [0, 4 + sum.length], widths: [5, 40, 11, 11, 10, 10, 10] }]), safeName('Laporan ' + (S.plan.name || 'show')) + '.xlsx');
  });
  on('repPdf', 'click', () => {
    const R = reportData();
    if (!R.rows.length) { ST.toast('Laporan masih kosong', 'err'); return; }
    const extra = '<div class="sum">' + reportSummary(R).map(([k, v]) => `<span><b>${esc(k)}:</b> ${esc(v)}</span>`).join('') + '</div>';
    printHtml(repTitle(), dateText(R.first.start), REP_HEAD, reportRows(R), extra);
  });
  on('repReset', 'click', () => {
    if (!S.report.items.length) return;
    if (!confirm('Mulai laporan baru?\nCatatan laporan sekarang dihapus — ekspor dulu bila perlu.')) return;
    ST.send('report_reset').then(r => { if (r && r.ok) { ST.toast('Laporan baru dimulai'); renderReport(); } });
  });

  // ═════════════════════════ Sambungan ke controller.js ═════════════════════════
  ST.on(s => {
    S = s;
    if (!S.plan) S.plan = { name: '', start: '', end: '', locked: false };
    if (!S.shows) S.shows = [];
    if (!S.report) S.report = { items: [] };
    renderLock();
    stageCheck();
    bakWatch();
    if (panelOpen()) {
      fillPlan(false);
      renderShows();
      if (!document.querySelector('[data-spane=report]').hidden) renderReport();
    }
  });

  window.STShow = { act, undo, plannedTimes, hm, showTab, clock, fmt, esc, signed };
})();
