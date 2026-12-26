// Logika bersama (engine.js): timer, kunci show, laporan, library, impor, batalkan.
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../public/js/engine.js');

function setup() {
  const S = E.defaultState();
  let t = 1_000_000;
  const x = (a, p) => E.exec(S, a, p || {}, 'FOH', { now: t });
  return { S, x, adv: ms => { t += ms; }, now: () => t };
}

test('start, jeda, tambah waktu, berikutnya', () => {
  const { S, x, adv } = setup();
  assert.ok(x('start').ok);
  adv(5000); x('pause');
  assert.equal(S.timer.elapsed, 5000);
  x('add', { seconds: 60 });
  assert.equal(S.timer.adjust, 60000);
  x('next');
  assert.equal(S.currentId, S.rundown[1].id);
  assert.equal(S.timer.elapsed, 0);
});

test('field FOH: jam mulai, PIC, catatan dibersihkan', () => {
  const { S, x } = setup();
  const r = x('timer_add', { title: 'Band', start: '9.05', pic: ' Agung ', notes: 'cue\r\nlampu' });
  const t = S.rundown.find(z => z.id === r.data.id);
  assert.equal(t.start, '09:05');
  assert.equal(t.pic, 'Agung');
  assert.equal(t.notes, 'cue\nlampu');
});

test('kunci show: rundown & dokumen terkunci, timer tetap jalan', () => {
  const { S, x } = setup();
  x('lock', { on: true });
  assert.equal(S.plan.locked, true);
  for (const a of ['timer_add', 'timer_delete', 'timer_move', 'rundown_import', 'restore']) {
    const r = x(a, { id: S.rundown[0].id, items: [{ title: 'A' }], rundown: [] });
    assert.equal(r.ok, false, a);
    assert.match(r.error, /terkunci/);
  }
  assert.ok(x('start').ok);
  assert.ok(x('add', { seconds: 30 }).ok);
  assert.ok(x('restore_timer', { currentId: S.currentId, timer: { running: false, elapsed: 0, adjust: 0 } }).ok);
  assert.ok(x('message', { text: 'WRAP UP' }).ok);
  x('lock', { on: false });
  assert.ok(x('timer_delete', { id: S.rundown[0].id }).ok);
});

test('batalkan hapus timer: restore mengembalikan id & posisi', () => {
  const { S, x } = setup();
  const snap = JSON.parse(JSON.stringify({ rundown: S.rundown, currentId: S.currentId, timer: S.timer }));
  x('timer_delete', { id: S.rundown[0].id });
  assert.equal(S.rundown.length, 4);
  x('restore', snap);
  assert.deepEqual(S.rundown.map(t => t.id), snap.rundown.map(t => t.id));
  assert.equal(S.currentId, snap.currentId);
});

test('laporan: aktual per segmen, pindah tak sengaja tidak dicatat, ulang dihitung', () => {
  const { S, x, adv } = setup();
  x('start'); adv(100000);
  x('reset', { autostart: true }); adv(50000);
  x('next'); adv(2000);
  x('next'); adv(30000);           // segmen 2 hanya 2 dtk → dibuang
  x('pause');
  const it = S.report.items;
  assert.equal(it.length, 2);
  assert.equal(it[0].run, 150000);
  assert.equal(it[0].title, 'Opening');
  assert.equal(it[1].title, 'Commercial Break');
  assert.equal(it[1].end, 0);
  assert.equal(it[1].run + E.segEl(S.timer, 0), 30000);
  x('report_reset');
  assert.equal(S.report.items.length, 0);
});

test('library show: simpan, timpa nama sama, buka, hapus', () => {
  const { S, x } = setup();
  x('plan', { name: 'Episode 12', start: '19:00', end: '21:00' });
  assert.equal(x('show_save', {}).data.updated, false);
  x('timer_add', { title: 'Tambahan' });
  assert.equal(x('show_save', { name: 'episode 12' }).data.updated, true);
  assert.equal(S.shows.length, 1);
  assert.equal(S.shows[0].rundown.length, 6);
  x('rundown_import', { items: [{ title: 'Lain', duration: 60 }] });
  assert.equal(S.rundown.length, 1);
  x('show_open', { id: S.shows[0].id });
  assert.equal(S.rundown.length, 6);
  assert.equal(S.plan.end, '21:00');
  x('show_delete', { id: S.shows[0].id });
  assert.equal(S.shows.length, 0);
});

test('normalize: plan, report, shows bertahan & data lama tetap terbaca', () => {
  const { S, x, adv } = setup();
  x('plan', { name: 'X', end: '23:01' }); x('show_save', {}); x('start'); adv(9000); x('next');
  const n = E.normalize(JSON.parse(JSON.stringify(S)));
  assert.equal(n.plan.end, '23:01');
  assert.equal(n.shows.length, 1);
  assert.equal(n.report.items.length, 2); // next saat jalan langsung memulai segmen berikut
  const old = E.normalize({ rundown: [{ id: 'a', title: 'Lama', duration: 60 }], bridge: { apiKey: 'x' } });
  assert.equal(old.rundown[0].notes, '');
  assert.equal(old.plan.locked, false);
  assert.equal(old.bridge, undefined);
});

test('laporan: show baru setelah jeda > 6 jam memulai laporan baru', () => {
  const { S, x, adv } = setup();
  x('start'); adv(60000); x('pause'); x('next'); x('start'); adv(30000); x('pause');
  x('load', { id: S.rundown[0].id });
  assert.equal(S.report.items.length, 2);
  adv(7 * 3600 * 1000); x('start'); adv(5000); x('pause');
  assert.equal(S.report.items.length, 1);
  assert.equal(S.report.items[0].id, S.rundown[0].id);
});

test('script MC: per segmen, tetap bisa saat show terkunci, ikut library & tidak hilang saat segmen diubah', () => {
  const { S, x } = setup();
  const id = S.rundown[0].id;
  x('lock', { on: true });
  assert.equal(x('timer_update', { id, title: 'X' }).ok, false);
  const r = x('script_set', { id, script: [{ k: 'mc', who: 'MC 1', text: 'SELAMAT MALAM//' }, { k: 'cue', text: 'BUMPER' }, { k: 'aneh', text: '' }, null] });
  assert.ok(r.ok);
  assert.deepEqual(S.rundown[0].script.map(l => [l.k, l.who, l.text]), [['mc', 'MC 1', 'SELAMAT MALAM//'], ['cue', '', 'BUMPER']]);
  x('lock', { on: false });
  x('timer_update', { id, title: 'Opening' });
  assert.equal(S.rundown[0].script.length, 2);
  x('show_save', { name: 'Show A' });
  assert.equal(S.shows[0].rundown[0].script.length, 2);
  x('script_set', { id, script: [] });
  assert.equal('script' in S.rundown[0], false); // daftar kosong tidak disimpan (database online)
  x('show_open', { id: S.shows[0].id });
  assert.equal(S.rundown[0].script[0].text, 'SELAMAT MALAM//');
  const big = Array.from({ length: 200 }, () => ({ text: 'A'.repeat(3000) }));
  x('script_set', { id: S.rundown[1].id, script: big });
  const sum = S.rundown[1].script.reduce((a, l) => a + l.text.length, 0);
  assert.ok(sum <= 20000, 'batas karakter per segmen: ' + sum);
  assert.equal(x('script_set', { id: 'nope', script: [] }).ok, false);
  x('plan', { venue: 'Yogyakarta', date: 'Senin, 9 November 2026' });
  assert.equal(S.plan.venue, 'Yogyakarta');
  assert.equal(E.normalize(JSON.parse(JSON.stringify(S))).plan.date, 'Senin, 9 November 2026');
});

test('"Sampai jam…" yang sudah lewat: Ulang = selesai (lewat waktu berhenti), Mulai = live lagi', () => {
  const C = require('../public/js/core.js');
  const S = E.defaultState();
  let t = Date.UTC(2026, 11, 25, 16, 0, 0); // 23:00 WIB
  const x = (a, p) => E.exec(S, a, p || {}, 'FOH', { now: t });
  const V = () => C.computeView(S, t, 'Asia/Jakarta');
  const id = S.rundown[0].id;
  x('timer_update', { id, mode: 'tod', target: '22:00' }); x('load', { id, reset: true });
  assert.equal(V().phase, 'over');
  assert.equal(V().text, '+1:00:00');
  x('reset');
  assert.equal(V().done, true); assert.equal(V().phase, 'normal'); assert.equal(V().text, '00:00');
  t += 60000; assert.equal(V().done, true);
  x('start'); assert.equal(V().phase, 'over'); assert.equal(V().live, true);
  x('reset'); x('timer_update', { id, target: '23:30' });
  assert.equal(V().live, true); assert.equal(V().text, '29:00');
  x('timer_update', { id, target: '22:00' }); x('reset');
  t += 20 * 3600 * 1000; // besok 19:01 → target 22:00 berikutnya aktif lagi
  assert.equal(V().live, true); assert.equal(V().done, false);
  assert.equal(E.normalize(JSON.parse(JSON.stringify(S))).timer.done, S.timer.done);
});

test('tampilan "Hanya pesan": message, toggle, alias, tersimpan', () => {
  const { S, x } = setup();
  x('view', { value: 'message_toggle' });
  assert.equal(S.display.view, 'message');
  x('view', { value: 'message_toggle' });
  assert.equal(S.display.view, 'timer');
  x('view', { value: 'pesan' });
  assert.equal(S.display.view, 'message');
  x('view', { value: 'toggle' }); // dari pesan → jam besar
  assert.equal(S.display.view, 'clock');
  assert.equal(x('view', { value: 'aneh' }).ok, false);
  assert.equal(S.display.view, 'clock');
  x('view', { value: 'message' });
  const N = E.normalize(JSON.parse(JSON.stringify(S)));
  assert.equal(N.display.view, 'message');
});
