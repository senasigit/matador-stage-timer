/*!
 * Matador Show — Rundown & Produksi: editor rundown (tabel), tersinkron langsung dengan Stage Timer.
 * Library show, impor, ekspor, laporan & cadangan ada di showkit.js (dipakai bersama).
 */
(function () {
  'use strict';

  const C = window.STCore, SC = window.STSchedule, K = window.STShow;
  const $ = id => document.getElementById(id);
  const esc = K.esc, fmt = K.fmt, act = K.act;
  let S = null, rowsKey = '', pending = false;

  ST.from = 'FOH';
  ST.connect('other');
  ST.ready.then(mode => {
    if (mode === 'cloud' && (!ST.room.id || !ST.room.key)) { location.replace('/'); return; }
    $('homeLink').href = ST.link('/', true);
    $('lnkTimer').href = ST.link('/controller', true);
    $('lnkBack').href = ST.link('/backstage', false);
    $('lnkScript').href = ST.link('/script', true);
  });
  ST.onStatus(c => {
    const el = $('conn');
    el.querySelector('.dot').className = 'dot' + (c ? ' ok' : '');
    el.querySelector('span').textContent = c ? 'Terhubung' : 'Menghubungkan…';
  });
  try { K.showTab(sessionStorage.getItem('st_ptab_prod') || 'rundown'); } catch (e) { K.showTab('rundown'); }

  ST.on(s => {
    S = s;
    const d = S.display;
    $('hdrShow').textContent = (S.plan && S.plan.name ? S.plan.name + ' · ' : '') + (d.brand || 'Rundown & Produksi');
    document.title = 'Rundown & Produksi · ' + (S.plan && S.plan.name || d.brand || 'Matador Show');
    $('edLock').hidden = !(S.plan && S.plan.locked);
    if (editing()) { pending = true; return; }
    renderRows();
  });

  // Jangan tulis ulang tabel saat sedang mengetik
  const editing = () => $('edRows').contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  $('edRows').addEventListener('focusout', () => setTimeout(() => { if (pending && !editing()) { pending = false; renderRows(); } }, 0));

  const MODES = [['down', 'Mundur'], ['up', 'Maju'], ['tod', 'Sampai jam']];
  function durText(t) { return t.mode === 'tod' ? (t.target || '') : t.mode === 'up' && !t.duration ? '' : C.formatDur(t.duration, t.duration >= 3600); }
  function renderRows() {
    if (!S) return;
    const P = S.plan || {}, L = !!P.locked;
    const key = JSON.stringify([S.rundown, S.currentId, P.start, L]);
    if (key === rowsKey) return;
    rowsKey = key;
    const at = SC.plannedMinutes(S.rundown, P);
    const dis = L ? ' disabled' : '';
    $('edRows').innerHTML = S.rundown.length ? S.rundown.map((t, i) => `<tr data-id="${esc(t.id)}" class="${t.id === S.currentId ? 'cur' : ''}">
        <td class="c-no">${i + 1}</td>
        <td class="c-at"><input data-f="start" value="${esc(t.start)}" placeholder="${at[i] != null ? SC.hm(at[i]) : '--:--'}" maxlength="5" inputmode="numeric" aria-label="Jam mulai"${dis}></td>
        <td class="c-ex" data-ex="${i}"></td>
        <td><input data-f="title" value="${esc(t.title)}" maxlength="80" aria-label="Judul segmen"${dis}></td>
        <td class="c-du"><input data-f="${t.mode === 'tod' ? 'target' : 'duration'}" value="${esc(durText(t))}" placeholder="${t.mode === 'tod' ? '21:00' : t.mode === 'up' ? 'bebas' : '5:00'}" aria-label="Durasi"${dis}></td>
        <td class="c-mo"><select data-f="mode" aria-label="Jenis timer"${dis}>${MODES.map(([v, l]) => `<option value="${v}"${v === t.mode ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
        <td class="c-sp"><input data-f="speaker" value="${esc(t.speaker)}" maxlength="80" aria-label="Host"${dis}></td>
        <td class="c-pic"><input data-f="pic" value="${esc(t.pic)}" maxlength="80" aria-label="PIC"${dis}></td>
        <td class="c-nt"><textarea data-f="notes" rows="1" maxlength="1000" aria-label="Catatan"${dis}>${esc(t.notes)}</textarea></td>
        <td class="c-act"><span class="mv"><button class="ib" data-a="up" title="Pindah ke atas"${dis}><svg class="ic"><use href="#i-up"/></svg></button><button class="ib" data-a="down" title="Pindah ke bawah"${dis}><svg class="ic"><use href="#i-down"/></svg></button></span>
          <button class="ib" data-a="dup" title="Duplikat"${dis}><svg class="ic"><use href="#i-copy"/></svg></button>
          <button class="ib del" data-a="del" title="Hapus"${dis}><svg class="ic"><use href="#i-trash"/></svg></button></td>
      </tr>`).join('') : '<tr><td colspan="10" class="empty">Rundown masih kosong — klik <b>Tambah segmen</b>, atau impor dari Excel / Google Sheets.</td></tr>';
    $('edRows').querySelectorAll('textarea').forEach(autosize);
    const total = S.rundown.reduce((a, t) => a + (t.mode === 'tod' ? 0 : t.duration), 0);
    const last = at.length ? at[at.length - 1] : null, lt = S.rundown[S.rundown.length - 1];
    const endPl = last != null && lt ? SC.hm(lt.mode === 'tod' ? SC.toMin(lt.target) : last + lt.duration / 60) : '';
    $('edInfo').innerHTML = `<b>${S.rundown.length}</b> segmen · total <b>${fmt(total)}</b>` +
      (P.start ? ` · mulai <b>${esc(P.start)}</b>` : ' · <span class="dim">jam mulai show belum diatur (tab Show &amp; library)</span>') +
      (endPl ? ` · selesai rencana <b>${endPl}</b>` : '') + (P.end ? ` · batas akhir <b>${esc(P.end)}</b>` : '');
    tick(true);
  }
  function autosize(el) { el.style.height = 'auto'; el.style.height = Math.min(140, el.scrollHeight + 2) + 'px'; }
  $('edRows').addEventListener('input', e => { if (e.target.tagName === 'TEXTAREA') autosize(e.target); });
  $('edRows').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Escape' && /INPUT|TEXTAREA/.test(e.target.tagName)) { e.target.value = e.target.defaultValue; e.target.blur(); }
  });

  // Simpan setiap kolom yang diubah
  $('edRows').addEventListener('change', e => {
    const el = e.target.closest('[data-f]');
    if (!el) return;
    const id = el.closest('tr').dataset.id, f = el.dataset.f, t = S.rundown.find(x => x.id === id);
    if (!t) return;
    let v = el.value.trim();
    const p = { id };
    if (f === 'duration') {
      const d = v === '' ? (t.mode === 'up' ? 0 : null) : C.parseDuration(v, 'm');
      if (d == null || (t.mode === 'down' && d <= 0)) { ST.toast('Format durasi salah — contoh 5:00, 5 (menit) atau 1:30:00', 'err'); el.value = el.defaultValue; return; }
      p.duration = d;
    } else if (f === 'start' || f === 'target') {
      v = v.replace('.', ':');
      if (v && !/^\d{1,2}:\d{2}$/.test(v)) { ST.toast('Format jam salah — contoh 14:30', 'err'); el.value = el.defaultValue; return; }
      p[f] = v;
    } else if (f === 'mode') {
      p.mode = v;
      if (v === 'tod' && !t.target) p.target = SC.hm((SC.toMin(t.start) || 0) + t.duration / 60) || '21:00';
      if (v === 'up') p.duration = t.duration;
    } else p[f] = v;
    act('timer_update', p).then(r => { if (r && r.ok) { el.defaultValue = el.value; flash(el); } else el.value = el.defaultValue; });
  });
  function flash(el) { el.classList.add('saved'); setTimeout(() => el.classList.remove('saved'), 700); }

  $('edRows').addEventListener('click', e => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const id = b.closest('tr').dataset.id, t = S.rundown.find(x => x.id === id);
    if (!t) return;
    const a = b.dataset.a;
    if (a === 'up' || a === 'down') act('timer_move', { id, dir: a === 'up' ? -1 : 1 });
    else if (a === 'dup') act('timer_add', Object.assign({}, t, { id: undefined, title: t.title + ' (salinan)', start: '', after: id }));
    else if (a === 'del') act('timer_delete', { id });
  });
  $('btnAdd').addEventListener('click', () => {
    if (S.plan && S.plan.locked) return;
    const last = S.rundown[S.rundown.length - 1];
    act('timer_add', { title: 'Segmen ' + (S.rundown.length + 1), duration: 300, after: last ? last.id : undefined }).then(r => {
      if (!r || !r.ok) return;
      setTimeout(() => {
        const row = r.data && document.querySelector(`#edRows tr[data-id="${r.data.id}"] [data-f=title]`);
        if (row) { row.focus(); row.select(); row.scrollIntoView({ block: 'nearest' }); }
      }, 350);
    });
  });

  // Jam perkiraan (offset jadwal) diperbarui tiap detik
  function tick(force) {
    if (!S || (!force && document.hidden)) return;
    const now = ST.now(), tz = ST.tz(), d = S.display;
    $('hdrClock').textContent = C.formatClock(now + C.clockOffset(S), tz, d.hour12, true);
    $('hdrTz').textContent = C.tzLabel(tz);
    const sc = SC.compute(S, now, tz);
    document.querySelectorAll('#edRows [data-ex]').forEach(td => {
      const r = sc.rows[+td.dataset.ex];
      let txt = '', cls = 'c-ex';
      if (r && r.start != null) {
        txt = C.formatClock(r.start, tz, d.hour12, false);
        if (r.status === 'done') cls += ' done';
        else if (r.planned != null) { const dm = Math.round((r.start - r.planned) / 60000); if (dm >= 1) cls += ' late'; else if (dm <= -1) cls += ' early'; }
      }
      if (td.textContent !== txt) td.textContent = txt;
      if (td.className !== cls) td.className = cls;
    });
  }
  setInterval(tick, 1000);

  window.STProd = { onTab: tab => { if (tab === 'rundown') { rowsKey = ''; renderRows(); } } };
})();
