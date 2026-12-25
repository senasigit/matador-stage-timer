// Format naskah Script MC: baca naskah tempelan / Word, judul segmen, ekspor.
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../public/js/scriptfmt.js');

const DOC = [
  '"FESTIVAL CONTOH 2026"',
  '1. REGISTRASI PESERTA - (07.30-08.00 - DUR: 30\')',
  'MC VO : KEPADA BAPAK/IBU DIMOHON UNTUK SEGERA MEMASUKI RUANGAN // TERIMAKASIH//',
  '>> KV & VIDEO LOOPING <<',
  '2. OPENING MC - (08.00-08.10 - DUR: 10\')',
  '>>>MC ON STAGE',
  'MC 1',
  'ASSALAMUALAIKUM WR WB/ SALAM SEJAHTERA UNTUK KITA SEMUA/',
  'SELAMAT PAGI//',
  'MC 2 : YANG KAMI HORMATI :',
  '1. DIREKTUR UTAMA PT CONTOH – BAPAK NAMA CONTOH',
  '2. KEPALA DAERAH – IBU NAMA CONTOH',
  '(NOTE : RESERVOIR DIBACA RESERVOAR)',
  '3. MENYANYIKAN LAGU INDONESIA RAYA - (08.10-08.20 - DUR: 10\')',
  'MC 1\tHADIRIN DIMOHON UNTUK BERDIRI//'
].join('\n');

test('judul segmen bernomor dengan jam; daftar VIP bernomor tidak dianggap segmen', () => {
  const d = F.parseDoc(DOC);
  assert.equal(d.sections.length, 3);
  assert.deepEqual(d.sections.map(s => [s.no, s.title, s.start, s.end, s.dur]), [
    [1, 'REGISTRASI PESERTA', '07:30', '08:00', 1800],
    [2, 'OPENING MC', '08:00', '08:10', 600],
    [3, 'MENYANYIKAN LAGU INDONESIA RAYA', '08:10', '08:20', 600]
  ]);
  assert.equal(d.pre.length, 1);
});

test('baris: MC VO, cue >> <<, aba-aba >>>, nama MC sendiri di satu baris, catatan, tab dari tabel Word', () => {
  const [s1, s2, s3] = F.parseDoc(DOC).sections;
  assert.deepEqual(s1.lines.map(l => [l.k, l.who]), [['mc', 'MC VO'], ['cue', '']]);
  assert.equal(s1.lines[1].text, 'KV & VIDEO LOOPING');
  assert.deepEqual(s2.lines.map(l => [l.k, l.who]), [['aba', ''], ['mc', 'MC 1'], ['mc', 'MC 2'], ['note', '']]);
  assert.equal(s2.lines[1].text, 'ASSALAMUALAIKUM WR WB/ SALAM SEJAHTERA UNTUK KITA SEMUA/\nSELAMAT PAGI//');
  assert.match(s2.lines[2].text, /^YANG KAMI HORMATI :\n1\. DIREKTUR/);
  assert.equal(s2.lines[3].text, 'NOTE : RESERVOIR DIBACA RESERVOAR');
  assert.deepEqual(s3.lines, [{ k: 'mc', who: 'MC 1', text: 'HADIRIN DIMOHON UNTUK BERDIRI//' }]);
});

test('tanpa jam: baris bernomor urut dipakai sebagai segmen', () => {
  const d = F.parseDoc('1. PEMBUKAAN\nMC 1 : SELAMAT MALAM//\n2. PENAMPILAN BAND\n>> BLACK OUT <<');
  assert.deepEqual(d.sections.map(s => s.title), ['PEMBUKAAN', 'PENAMPILAN BAND']);
});

test('judul segmen, teks salin & HTML aman', () => {
  assert.equal(F.heading({ title: 'Indonesia Raya', mode: 'down', duration: 600 }, 3, { start: '08:20', end: '08:30' }), "3. INDONESIA RAYA - (08.20-08.30 - DUR: 10')");
  assert.equal(F.heading({ title: 'Doa', mode: 'down', duration: 90 }, 4), '4. DOA - (DUR: 1\'30")');
  const lines = [{ k: 'mc', who: 'mc 1', text: 'selamat <pagi>/ //' }, { k: 'cue', text: 'bumper' }];
  assert.equal(F.toText({ name: 'Acara' }, [{ head: '1. A', lines }]), '"ACARA"\n\n1. A\nMC 1 : SELAMAT <PAGI>/ //\n>> BUMPER <<\n');
  const h = F.scriptHtml(lines);
  assert.ok(!h.includes('<PAGI>') && h.includes('&lt;PAGI&gt;'));
  assert.ok(h.includes('<span class="p2">//</span>') && h.includes('sl-cue'));
  const back = F.parseDoc(F.toText({}, [{ head: '1. A - (DUR: 5\')', lines }])).sections[0].lines;
  assert.deepEqual(back.map(l => [l.k, l.who, l.text]), [['mc', 'MC 1', 'SELAMAT <PAGI>/ //'], ['cue', '', 'BUMPER']]);
});

test('docx: A5 landscape, Times New Roman, cue merah, teks Word terbaca balik', () => {
  const e = F.docxEntries({ name: 'Acara', venue: 'Yogyakarta', date: '9 Nov 2026' }, [{ head: '1. A', lines: [{ k: 'cue', text: 'x & y' }] }], { pagePerSeg: true });
  const doc = e.find(f => f.name === 'word/document.xml').text;
  assert.match(doc, /w:w="11906" w:h="8391" w:orient="landscape"/);
  assert.match(doc, /FF0000.*&gt;&gt; X &amp; Y &lt;&lt;/);
  assert.match(e.find(f => f.name === 'word/styles.xml').text, /Times New Roman/);
  assert.match(e.find(f => f.name === 'word/header1.xml').text, /YOGYAKARTA, 9 NOV 2026/);
  assert.equal(F.docxText('<w:p><w:r><w:t>MC 1</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>MC 2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>HALO &amp; //</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'),
    'MC 1\nMC 2\tHALO & //\n');
});
