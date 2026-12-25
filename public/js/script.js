/*!
 * Matador Show — Script MC: naskah MC per segmen rundown (editor FOH / produksi).
 * Naskah disimpan di tiap segmen (timer.script), jadi ikut rundown, library show, cadangan & sinkron online.
 * Tampilan baca untuk MC: /mc.
 */
(function () {
  'use strict';

  const C = window.STCore, SC = window.STSchedule, F = window.STScript, SH = window.STSheet;
  const $ = id => document.getElementById(id);
  const esc = F.esc;
  const KIND_OPTS = Object.keys(F.KINDS).map(k => `<option value="${k}">${esc(F.KINDS[k])}</option>`).join('');
  let S = null, sel = null, view = 'edit', segsKey = '', linesKey = '', pendingLines = false, lastLive = null;
  let saveTimer = null, saveFor = null, domFor = null;
  const undoStack = [];
  let follow = localStorage.getItem('st_sc_follow') !== '0';
  let pagePerSeg = localStorage.getItem('st_sc_page') !== '0';
  try { sel = sessionStorage.getItem('st_sc_sel') || null; } catch (e) { /* abaikan */ }

  ST.from = 'FOH';
  ST.connect('other');
  ST.ready.then(mode => {
    if (mode === 'cloud' && (!ST.room.id || !ST.room.key)) { location.replace('/'); return; }
    $('homeLink').href = ST.link('/', true);
    $('lnkTimer').href = ST.link('/controller', true);
    $('lnkProd').href = ST.link('/produksi', true);
    $('lnkMc').href = ST.link('/mc', false);
  });
  ST.onStatus(c => {
    const el = $('conn');
    el.querySelector('.dot').className = 'dot' + (c ? ' ok' : '');
    el.querySelector('span').textContent = c ? 'Terhubung' : 'Menghubungkan…';
  });
  $('follow').checked = follow;
  $('follow').addEventListener('change', () => {
    follow = $('follow').checked;
    localStorage.setItem('st_sc_follow', follow ? '1' : '0');
    if (follow && S && S.currentId) select(S.currentId);
  });

  const seg = id => (S && S.rundown.find(t => t.id === id)) || null;
  const editing = () => $('lines').contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  const uid = () => Math.random().toString(16).slice(2, 12).padEnd(10, '0');

  ST.on(s => {
    S = s;
    $('hdrShow').textContent = (S.plan && S.plan.name ? S.plan.name + ' · ' : '') + (S.display.brand || 'Naskah MC per segmen');
    document.title = 'Script MC · ' + (S.plan && S.plan.name || S.display.brand || 'Matador Show');
    if (!seg(sel)) sel = (S.currentId && seg(S.currentId)) ? S.currentId : (S.rundown[0] && S.rundown[0].id) || null;
    if (follow && S.currentId !== lastLive && !editing()) { flushSave(); if (seg(S.currentId)) sel = S.currentId; }
    lastLive = S.currentId;
    renderSegs();
    if (editing()) { pendingLines = true; renderHead(); return; }
    render();
  });
  $('lines').addEventListener('focusout', () => setTimeout(() => {
    if (pendingLines && !editing()) { pendingLines = false; render(); }
  }, 0));

  // ───────── Jam rencana tiap segmen ─────────
  function planned() {
    const mins = SC.plannedMinutes(S.rundown, S.plan);
    return S.rundown.map((t, i) => {
      const m = mins[i];
      if (m == null) return null;
      let end = t.mode === 'tod' && t.target ? SC.toMin(t.target) : m + t.duration / 60;
      if (end != null && end < m) end += 1440;
      return { start: SC.hm(m), end: end == null ? '' : SC.hm(end) };
    });
  }
  function headOf(t) {
    const i = S.rundown.indexOf(t);
    return F.heading(t, i + 1, planned()[i]);
  }

  // ───────── Daftar segmen ─────────
  function renderSegs() {
    const pl = planned();
    const key = JSON.stringify([S.rundown.map(t => [t.id, t.title, t.duration, t.mode, (t.script || []).length]), pl, S.currentId, sel]);
    if (key === segsKey) return;
    segsKey = key;
    $('segs').innerHTML = S.rundown.length ? S.rundown.map((t, i) => {
      const n = (t.script || []).length, p = pl[i];
      const meta = [p && p.start ? p.start.replace(':', '.') : '', t.mode === 'tod' ? 's/d ' + (t.target || '') : C.formatDur(t.duration, t.duration >= 3600), t.speaker].filter(Boolean).join(' · ');
      return `<li data-id="${esc(t.id)}" class="${t.id === sel ? 'sel' : ''} ${t.id === S.currentId ? 'live' : ''}">` +
        `<span class="no">${i + 1}</span><span class="tt">${esc(t.title)}</span><span class="cnt ${n ? 'has' : ''}" title="${n} baris naskah">${n}</span>` +
        `<span class="mt">${esc(meta)}</span></li>`;
    }).join('') : '<li class="empty">Rundown masih kosong. Tambah segmen di <b>Produksi</b>, atau <b>Impor naskah</b> — segmen dibuat dari judul di naskah.</li>';
    const li = $('segs').querySelector('li.sel');
    if (li) li.scrollIntoView({ block: 'nearest' });
  }
  $('segs').addEventListener('click', e => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    if (follow && li.dataset.id !== S.currentId) { follow = false; $('follow').checked = false; localStorage.setItem('st_sc_follow', '0'); }
    select(li.dataset.id);
  });
  function select(id) {
    if (!seg(id)) return;
    flushSave();
    sel = id;
    try { sessionStorage.setItem('st_sc_sel', id); } catch (e) { /* abaikan */ }
    renderSegs();
    render(true);
  }

  // ───────── Editor baris naskah ─────────
  function renderHead() {
    const t = seg(sel);
    $('edHead').textContent = t ? headOf(t) : 'Belum ada segmen';
    $('edSub').innerHTML = t ? [t.id === S.currentId ? '<span class="live">● SEDANG JALAN</span>' : '', t.speaker && 'Pengisi: ' + esc(t.speaker), t.pic && 'PIC: ' + esc(t.pic), t.notes && 'Cue: ' + esc(t.notes)].filter(Boolean).join(' · ') : '';
  }
  function render(force) {
    renderHead();
    const t = seg(sel);
    $('addBar').hidden = !t || view !== 'edit';
    $('lines').hidden = view !== 'edit';
    $('card').hidden = view !== 'card';
    renderWho();
    if (view === 'card') { renderCard(); return; }
    const key = sel + '|' + JSON.stringify(t ? t.script || [] : null);
    if (!force && key === linesKey) return;
    linesKey = key;
    domFor = t ? t.id : null;
    if (!t) { $('lines').innerHTML = '<div class="sc-empty">Pilih segmen di kiri.</div>'; return; }
    const lines = t.script || [];
    $('lines').innerHTML = lines.length ? lines.map(rowHtml).join('')
      : '<div class="sc-empty">Belum ada naskah untuk segmen ini.<br>Klik <b>Ucapan MC</b> / <b>Cue</b> di bawah, atau <b>Impor naskah</b> dari Word.</div>';
    $('lines').querySelectorAll('textarea').forEach(autosize);
  }
  function rowHtml(l) {
    const ph = { mc: 'Ucapan MC… pakai / dan // untuk jeda', cue: 'mis. BUMPER KV / LIGHTING BLACK OUT 100%', aba: 'mis. MC ON STAGE / ENDING SAMBUTAN', note: 'mis. NOTE : RESERVOIR DIBACA RESERVOAR' }[l.k];
    return `<div class="ln k-${l.k}" data-id="${esc(l.id || uid())}">` +
      `<div class="ln-l"><select data-f="k" aria-label="Jenis baris">${KIND_OPTS.replace(`value="${l.k}"`, `value="${l.k}" selected`)}</select>` +
      `<input type="text" data-f="who" list="whoList" maxlength="40" placeholder="MC 1" value="${esc(l.who || '')}" aria-label="Nama MC"${l.k === 'mc' ? '' : ' hidden'}></div>` +
      `<textarea data-f="text" rows="1" maxlength="3000" placeholder="${esc(ph)}">${esc(l.text || '')}</textarea>` +
      `<div class="ln-a"><button class="btn sm icon ghost" data-a="up" title="Naik"><svg class="ic"><use href="#i-up"/></svg></button>` +
      `<button class="btn sm icon ghost" data-a="down" title="Turun"><svg class="ic"><use href="#i-down"/></svg></button>` +
      `<button class="btn sm icon ghost danger" data-a="del" title="Hapus baris"><svg class="ic"><use href="#i-trash"/></svg></button></div></div>`;
  }
  function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.max(32, ta.scrollHeight + 2) + 'px'; }
  function renderWho() {
    const set = new Set(F.WHO_DEFAULT);
    S.rundown.forEach(t => (t.script || []).forEach(l => { if (l.who) set.add(l.who.toUpperCase()); }));
    const html = [...set].map(w => `<option value="${esc(w)}">`).join('');
    if ($('whoList').innerHTML !== html) $('whoList').innerHTML = html;
  }
  function collect() {
    return [...$('lines').querySelectorAll('.ln')].map(r => ({
      id: r.dataset.id, k: r.querySelector('[data-f=k]').value,
      who: r.querySelector('[data-f=k]').value === 'mc' ? r.querySelector('[data-f=who]').value.trim() : '',
      text: r.querySelector('[data-f=text]').value
    }));
  }
  const clean = list => JSON.stringify(window.STEngine.cleanScript(list).map(l => [l.k, l.who, l.text]));

  function scheduleSave() { saveFor = sel; clearTimeout(saveTimer); saveTimer = setTimeout(flushSave, 700); }
  function flushSave(label) {
    clearTimeout(saveTimer); saveTimer = null;
    const id = saveFor || sel; saveFor = null;
    const t = seg(id);
    if (!t || id !== sel || domFor !== id) return Promise.resolve();
    const next = collect(), prev = t.script || [];
    if (clean(next) === clean(prev)) return Promise.resolve();
    return save(id, next, prev, label || 'Naskah diubah');
  }
  function save(id, next, prev, label, quiet) {
    undoStack.push({ id, script: JSON.parse(JSON.stringify(prev)), label });
    if (undoStack.length > 60) undoStack.shift();
    return ST.send('script_set', { id, script: next }, { silent: true }).then(r => {
      if (!r || !r.ok) { ST.toast((r && r.error) || 'Naskah gagal disimpan', 'err'); return r; }
      const el = document.activeElement;
      if (el && $('lines').contains(el) && el.tagName === 'TEXTAREA') { el.classList.add('saved'); setTimeout(() => el.classList.remove('saved'), 600); }
      if (!quiet && label !== 'Naskah diubah') snack(label);
      return r;
    });
  }

  $('lines').addEventListener('input', e => {
    if (e.target.tagName === 'TEXTAREA') autosize(e.target);
    scheduleSave();
  });
  $('lines').addEventListener('change', e => {
    const f = e.target.dataset.f;
    if (f === 'k') {
      const r = e.target.closest('.ln'), k = e.target.value;
      r.className = 'ln k-' + k;
      const who = r.querySelector('[data-f=who]');
      who.hidden = k !== 'mc';
      if (k === 'mc' && !who.value) who.value = lastWho(r);
      saveFor = sel; flushSave();
    } else if (f === 'who') { saveFor = sel; flushSave(); }
  });
  $('lines').addEventListener('keydown', e => {
    if (e.target.tagName !== 'TEXTAREA') return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      const r = e.target.closest('.ln');
      addLine(r.querySelector('[data-f=k]').value, r);
    }
  });
  $('lines').addEventListener('click', e => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const r = b.closest('.ln');
    if (b.dataset.a === 'up' && r.previousElementSibling) r.parentNode.insertBefore(r, r.previousElementSibling);
    else if (b.dataset.a === 'down' && r.nextElementSibling) r.parentNode.insertBefore(r.nextElementSibling, r);
    else if (b.dataset.a === 'del') r.remove();
    else return;
    saveFor = sel;
    flushSave(b.dataset.a === 'del' ? 'Baris dihapus' : 'Urutan diubah');
    if (!$('lines').querySelector('.ln')) render(true);
  });
  function lastWho(before) {
    const rows = [...$('lines').querySelectorAll('.ln')];
    const upto = before ? rows.slice(0, rows.indexOf(before) + 1) : rows;
    for (let i = upto.length - 1; i >= 0; i--) {
      const k = upto[i].querySelector('[data-f=k]').value, w = upto[i].querySelector('[data-f=who]').value.trim();
      if (k === 'mc' && w) return w;
    }
    return 'MC 1';
  }
  function addLine(k, after) {
    if (!seg(sel)) { ST.toast('Pilih segmen dulu', 'err'); return; }
    const emp = $('lines').querySelector('.sc-empty');
    if (emp) emp.remove();
    const tmp = document.createElement('div');
    tmp.innerHTML = rowHtml({ id: uid(), k, who: k === 'mc' ? lastWho(after) : '', text: '' });
    const row = tmp.firstChild;
    if (after && after.nextSibling) after.parentNode.insertBefore(row, after.nextSibling);
    else $('lines').appendChild(row);
    const ta = row.querySelector('textarea');
    ta.focus();
    row.scrollIntoView({ block: 'nearest' });
  }
  $('addBar').addEventListener('click', e => {
    const b = e.target.closest('button[data-add]');
    if (b) addLine(b.dataset.add);
  });

  // ───────── Batalkan ─────────
  let snackT = null;
  function snack(text) {
    $('snackText').textContent = text;
    $('snack').hidden = false;
    clearTimeout(snackT);
    snackT = setTimeout(() => { $('snack').hidden = true; }, 8000);
  }
  function undo() {
    clearTimeout(saveTimer); saveTimer = null; saveFor = null;
    const u = undoStack.pop();
    $('snack').hidden = true;
    if (!u) { ST.toast('Tidak ada yang bisa dibatalkan'); return; }
    if (!seg(u.id)) { ST.toast('Segmen itu sudah tidak ada', 'err'); return; }
    ST.send('script_set', { id: u.id, script: u.script }, { silent: true }).then(r => {
      if (r && r.ok) {
        ST.toast('Dibatalkan: ' + u.label);
        if (u.id !== sel) select(u.id); else { linesKey = ''; }
      }
    });
  }
  $('snackUndo').addEventListener('click', undo);
  document.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return;
    if (/INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName || '') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    undo();
  });

  // ───────── Kartu MC (pratinjau seperti hasil cetak) ─────────
  $('viewMode').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    flushSave();
    view = b.dataset.v;
    $('viewMode').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    render(true);
  });
  function meta() { return { name: S.plan.name || S.display.brand || '', venue: S.plan.venue || '', date: S.plan.date || '' }; }
  function headerHtml(m) {
    return m.name || m.venue || m.date ? `<div class="hd">${m.name ? '"' + esc(F.up(m.name)) + '"' : ''}<small>${esc(F.up([m.venue, m.date].filter(Boolean).join(', ')))}</small></div>` : '';
  }
  function renderCard() {
    const t = seg(sel);
    $('card').innerHTML = t ? `<div class="sc-paper">${headerHtml(meta())}<h3>${esc(headOf(t))}</h3>${F.scriptHtml(t.script || []) || '<p><i>(belum ada naskah)</i></p>'}</div>` : '';
  }

  // ───────── Ekspor: Word, PDF, teks ─────────
  function allSegs() { const pl = planned(); return S.rundown.map((t, i) => ({ head: F.heading(t, i + 1, pl[i]), lines: t.script || [] })); }
  const fileName = ext => ('Script MC - ' + (S.plan.name || S.display.brand || 'show')).replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.' + ext;
  $('expDocx').addEventListener('click', () => {
    flushSave();
    const blob = SH.zip(F.docxEntries(meta(), allSegs(), { pagePerSeg }), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    SH.download(blob, fileName('docx'));
    ST.toast('Naskah diekspor ke Word (A5 landscape)');
  });
  $('expPdf').addEventListener('click', () => {
    flushSave();
    const m = meta(), hd = headerHtml(m);
    const body = allSegs().map((s, i) => `<section class="seg">${pagePerSeg || i === 0 ? hd : ''}<h3>${esc(s.head)}</h3>${F.scriptHtml(s.lines)}</section>`).join('');
    const css = `@page{size:A5 landscape;margin:12mm 14mm}body{margin:0;font:12pt/1.45 'Times New Roman',Times,serif;color:#000;text-align:justify}
      .hd{text-align:center;font-weight:bold;margin-bottom:10pt}.hd small{display:block;font-weight:normal}h3{font-size:12pt;margin:0 0 6pt;text-align:left}
      .seg{${pagePerSeg ? 'break-after:page' : 'margin-bottom:14pt'}}.seg:last-child{break-after:auto}.sl{margin:0 0 6pt}.sl-mc .who{display:block;font-weight:bold}
      .sl-cue{text-align:center;font-weight:bold;color:#e00000}.sl-aba{font-weight:bold}.sl-note,.nt{font-style:italic}.cu{color:#e00000;font-weight:bold}`;
    const f = $('printFrame');
    f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { ST.toast('Gagal membuka jendela cetak', 'err'); } };
    f.srcdoc = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>${esc(fileName('pdf'))}</title><style>${css}</style></head><body>${body}</body></html>`;
  });
  $('expCopy').addEventListener('click', () => {
    flushSave();
    const text = F.toText(meta(), allSegs());
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(
      () => ST.toast('Seluruh naskah disalin sebagai teks'),
      () => ST.toast('Browser menolak menyalin — coba lagi', 'err'));
  });

  // ───────── Info acara ─────────
  function openDlg(d) { if (!d.open) d.showModal(); }
  document.querySelectorAll('dialog [data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
  $('btnInfo').addEventListener('click', () => {
    const f = $('formInfo');
    f.name.value = S.plan.name || ''; f.venue.value = S.plan.venue || ''; f.date.value = S.plan.date || '';
    $('optPage').checked = pagePerSeg;
    openDlg($('dlgInfo'));
  });
  $('formInfo').addEventListener('submit', e => {
    e.preventDefault();
    const f = $('formInfo');
    pagePerSeg = $('optPage').checked;
    localStorage.setItem('st_sc_page', pagePerSeg ? '1' : '0');
    ST.send('plan', { name: f.name.value, venue: f.venue.value, date: f.date.value }).then(r => { if (r && r.ok) { $('dlgInfo').close(); ST.toast('Info acara disimpan'); } });
  });

  // ───────── Impor naskah (tempel / .docx / .txt) ─────────
  let parsed = null, impMode = 'replace';
  $('btnImport').addEventListener('click', () => { $('impStep1').hidden = false; $('impStep2').hidden = true; openDlg($('dlgImport')); setTimeout(() => $('impText').focus(), 50); });
  $('impFile').addEventListener('change', () => {
    const file = $('impFile').files[0];
    $('impFile').value = '';
    if (!file) return;
    const p = /\.docx$/i.test(file.name)
      ? file.arrayBuffer().then(b => SH.zipText(b, 'word/document.xml')).then(xml => { if (!xml) throw new Error('File Word tidak berisi teks'); return F.docxText(xml); })
      : /\.doc$/i.test(file.name) ? Promise.reject(new Error('File .doc lama belum didukung — simpan sebagai .docx di Word'))
        : file.text();
    p.then(t => { $('impText').value = t; readImport(); }, err => ST.toast(err.message || 'File tidak bisa dibaca', 'err'));
  });
  $('impRead').addEventListener('click', readImport);
  $('impBack').addEventListener('click', () => { $('impStep1').hidden = false; $('impStep2').hidden = true; });
  $('impMode').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    impMode = b.dataset.v;
    $('impMode').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  });
  function readImport() {
    const text = $('impText').value;
    if (!text.trim()) { ST.toast('Tempel naskah dulu', 'err'); return; }
    const d = F.parseDoc(text), pl = planned();
    const rows = d.sections.map(s => ({ title: s.title, no: s.no, start: s.start, dur: s.dur, lines: s.lines, target: '' }));
    if (!rows.length) rows.push({ title: '(naskah tanpa judul segmen)', no: '', start: '', dur: 0, lines: d.pre, target: sel || 'new', single: true });
    else if (d.pre.some(l => l.k !== 'mc' || l.text.length > 60)) rows.unshift({ title: '(sebelum segmen pertama)', no: '', start: '', dur: 0, lines: d.pre, target: 'skip' });
    // Pasangkan ke rundown: judul sama → judul mirip → jam rencana sama → segmen baru
    const used = new Set(), keyed = S.rundown.map(t => F.key(t.title));
    const pick = fn => { const i = S.rundown.findIndex((t, k) => !used.has(t.id) && fn(t, k)); return i < 0 ? null : S.rundown[i].id; };
    rows.forEach(r => {
      if (r.target) { if (r.target !== 'skip' && r.target !== 'new') used.add(r.target); return; }
      const k = F.key(r.title);
      const id = pick((t, i) => keyed[i] === k) ||
        pick((t, i) => k.length >= 4 && keyed[i].length >= 4 && (keyed[i].includes(k) || k.includes(keyed[i]))) ||
        (r.start ? pick((t, i) => pl[i] && pl[i].start === r.start) : null);
      r.target = id || 'new';
      if (id) used.add(id);
    });
    parsed = rows;
    const opts = '<option value="skip">— Lewati —</option><option value="new">+ Segmen baru</option>' +
      S.rundown.map((t, i) => `<option value="${esc(t.id)}">${i + 1}. ${esc(t.title)}</option>`).join('');
    $('impRows').innerHTML = rows.map((r, i) => `<tr><td>${esc(r.no)}</td><td><b>${esc(r.title)}</b>${r.start ? ' <span class="small">' + esc(r.start) + '</span>' : ''}</td>` +
      `<td>${r.lines.length}</td><td><select data-i="${i}">${opts.replace(`value="${esc(r.target)}"`, `value="${esc(r.target)}" selected`)}</select></td></tr>`).join('');
    const matched = rows.filter(r => r.target !== 'new' && r.target !== 'skip').length, created = rows.filter(r => r.target === 'new').length;
    $('impSum').innerHTML = `Ditemukan <b>${d.sections.length || 1}</b> bagian naskah, <b>${rows.reduce((a, r) => a + r.lines.length, 0)}</b> baris. ` +
      `<b>${matched}</b> cocok dengan rundown` + (created ? `, <b>${created}</b> akan dibuat sebagai segmen baru` : '') + '. Periksa pasangan di bawah, lalu klik <b>Pasang naskah</b>.';
    $('impStep1').hidden = true; $('impStep2').hidden = false;
  }
  $('impRows').addEventListener('change', e => { const s = e.target.closest('select[data-i]'); if (s) parsed[+s.dataset.i].target = s.value; });
  $('impApply').addEventListener('click', () => {
    if (!parsed) return;
    flushSave();
    const btn = $('impApply'); btn.disabled = true;
    const byId = {};
    let made = 0, set = 0, err = null;
    parsed.forEach(r => { if (r.target !== 'skip' && r.target !== 'new') (byId[r.target] = byId[r.target] || []).push(...r.lines); });
    let chain = Promise.resolve();
    Object.keys(byId).forEach(id => {
      chain = chain.then(() => {
        const t = seg(id); if (!t) return;
        const prev = t.script || [];
        const next = impMode === 'append' ? prev.concat(byId[id]) : byId[id];
        return save(id, next, prev, 'Naskah diimpor', true).then(r => { if (r && r.ok) set++; else err = err || (r && r.error); });
      });
    });
    parsed.filter(r => r.target === 'new' && r.lines.length).forEach(r => {
      chain = chain.then(() => ST.send('timer_add', { title: r.title || 'Segmen baru', duration: r.dur || 300, start: r.start, script: r.lines }, { silent: true })
        .then(x => { if (x && x.ok) made++; else err = err || (x && x.error); }));
    });
    chain.then(() => {
      btn.disabled = false;
      $('dlgImport').close();
      linesKey = '';
      if (err) ST.toast(err, 'err');
      if (set || made) snack(`Naskah dipasang: ${set} segmen` + (made ? `, ${made} segmen baru` : ''));
    });
  });

  // ───────── Jam ─────────
  setInterval(() => {
    if (!S) return;
    const tz = ST.tz(), d = S.display;
    $('hdrClock').textContent = C.formatClock(ST.now() + C.clockOffset(S), tz, d.hour12, true);
    $('hdrTz').textContent = C.tzLabel(tz);
  }, 500);
})();
