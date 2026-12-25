// Impor rundown dari tabel (Excel / CSV / Google Sheets).
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../public/js/importer.js');

const THE_DAY = [
  ['RUNDOWN EVENT CONTOH • Numb.', 'TIME START', 'DUE', 'DUR', 'MAIN STAGE', '', 'Numb.', 'TIME START', 'DUE', 'DUR', 'LOUNGE'],
  ['1', '14:30', '15:00', '0:30', 'BAND A', '', '1', '14:40', '15:10', '0:30', 'BAND X'],
  ['2', '15:00', '15:15', '0:15', 'change over', '', '2', '15:10', '16:40', '1:30', 'change over'],
  ['3', '15:15', '15:55', '0:40', 'BAND B', '', '', '', '', '', ''],
  ['4', '23:01', '23:01', '0:00', 'curfew', '', '', '', '', '', '']
];

test('header & kolom dikenali (jam, selesai, durasi, judul); kolom ganda diabaikan', () => {
  const g = I.guess(THE_DAY);
  assert.equal(g.header, 0);
  assert.deepEqual(g.map.slice(0, 5), ['', 'start', 'end', 'duration', 'title']);
  assert.equal(g.map[10], '');
});

test('baris → segmen; "0:30" = 30 menit; curfew jadi batas akhir & tidak dicentang', () => {
  const g = I.guess(THE_DAY);
  const b = I.build(THE_DAY, g.header, g.map);
  assert.equal(b.items.length, 4);
  assert.equal(b.items[0].duration, 1800);
  assert.equal(b.items[0].start, '14:30');
  assert.equal(b.items[3].use, false);
  assert.deepEqual(b.plan, { start: '14:30', end: '23:01' });
  assert.equal(I.build(THE_DAY, g.header, g.map, { durFormat: 'ms' }).items[0].duration, 30);
});

test('tanpa kolom durasi: dihitung dari jam mulai berikutnya / rentang jam', () => {
  const rows = [['Jam', 'Acara', 'PIC', 'Cue SD', 'LX'], ['14.30 - 15.00', 'Opening', 'A', 'stand by', 'blackout'], ['15:00', 'Band', 'B', '', ''], ['15:45', 'Close', '', '', '']];
  const g = I.guess(rows);
  const b = I.build(rows, g.header, g.map);
  assert.equal(b.items[0].duration, 1800);
  assert.equal(b.items[1].duration, 2700);
  assert.equal(b.items[2].durGuess, true);
  assert.equal(b.items[0].pic, 'A');
  assert.equal(b.items[0].notes, 'Cue SD: stand by\nLX: blackout');
});

test('format durasi & jam', () => {
  assert.equal(I.durSec('30'), 1800);
  assert.equal(I.durSec('1:30:00'), 5400);
  assert.equal(I.durSec("30'"), 1800);
  assert.equal(I.durSec('1j 30m'), 5400);
  assert.equal(I.durSec('0.0208333'), 1800);
  assert.equal(I.clockMin('2:30 PM'), 870);
  assert.equal(I.clockMin('14.30'), 870);
});

test('memilih sheet rundown dari file dengan banyak sheet', () => {
  const sheets = [
    { name: 'CALLSHEET', rows: [['Nama', 'Jam', 'PIC'], ['Andi', '06:00', 'Audio'], ['Budi', '07:00', 'LX']] },
    { name: 'THE DAY', rows: THE_DAY }
  ];
  assert.equal(I.pickSheet(sheets), 1);
});
