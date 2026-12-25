// Jadwal: jam rencana vs perkiraan & offset (telat / lebih cepat).
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../public/js/engine.js');
const SC = require('../public/js/schedule.js');

test('jam rencana dari jam mulai show + durasi, jam tetap per segmen menang', () => {
  const rd = [{ duration: 1800, mode: 'down' }, { duration: 900, mode: 'down', start: '' }, { duration: 600, mode: 'down', start: '15:00' }, { duration: 600, mode: 'down' }];
  assert.deepEqual(SC.plannedMinutes(rd, { start: '14:00' }).map(SC.hm), ['14:00', '14:30', '15:00', '15:10']);
  assert.deepEqual(SC.plannedMinutes([{ duration: 3600, mode: 'down', start: '23:30' }, { duration: 60, mode: 'down' }], {}).map(SC.hm), ['23:30', '00:30']);
});

test('offset: segmen dimulai 5 menit terlambat → TELAT +5:00', () => {
  const S = E.defaultState();
  S.display.timezone = 'UTC';
  S.plan.start = '10:00';
  const t0 = Date.UTC(2026, 11, 26, 10, 5, 0);
  E.exec(S, 'start', {}, 'FOH', { now: t0 });
  const sc = SC.compute(S, t0 + 1000, 'UTC');
  assert.equal(sc.offset, 300);
  assert.equal(SC.offsetText(sc.offset), 'TELAT +05:00');
  assert.equal(sc.rows[1].start - sc.rows[1].planned, 300000);
  assert.equal(SC.offsetText(-120), 'LEBIH CEPAT −02:00');
  assert.equal(SC.offsetText(10), 'TEPAT WAKTU');
});
