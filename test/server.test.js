// Server lokal: HTTP API, OSC (QLab), halaman modul, dan penyimpanan.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90), OSC = 7900 + Math.floor(Math.random() * 90);
const B = 'http://127.0.0.1:' + PORT;
let srv, dir;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = (a, p) => fetch(B + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: a, params: p || {}, from: 'FOH' }) }).then(r => r.json());
const state = () => fetch(B + '/api/state').then(r => r.json());

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-test-'));
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { ST_DATA_DIR: dir, PORT: String(PORT), OSC_PORT: String(OSC) }), stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(B + '/api/time'); return; } catch (e) { await sleep(100); } }
  throw new Error('server tidak menyala');
});
test.after(async () => {
  if (srv && srv.exitCode === null) await new Promise(r => { srv.once('exit', r); srv.kill(); });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('halaman modul tersedia', async () => {
  for (const p of ['/', '/controller', '/produksi', '/backstage', '/script', '/mc', '/display', '/hp', '/share']) {
    const r = await fetch(B + p);
    assert.equal(r.status, 200, p);
    assert.match(await r.text(), /<!DOCTYPE html>/i, p);
  }
});

test('HTTP: jalan pintas QLab / Companion', async () => {
  const r = await fetch(B + '/api/start').then(x => x.json());
  assert.equal(r.ok, true);
  assert.equal((await state()).timer.running, true);
  await fetch(B + '/api/message?text=WRAP%20UP&color=red');
  const s = await state();
  assert.equal(s.message.text, 'WRAP UP');
  assert.equal(s.message.visible, true);
  assert.equal((await fetch(B + '/api/timer_delete')).status, 404); // perintah internal tidak dari luar
});

test('OSC: /timer/pause dari QLab', async () => {
  const sock = dgram.createSocket('udp4');
  const str = s => { const b = Buffer.from(s + '\0'); return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]); };
  await new Promise(r => sock.send(Buffer.concat([str('/timer/pause'), str(',')]), OSC, '127.0.0.1', r));
  sock.close();
  await sleep(300);
  assert.equal((await state()).timer.running, false);
});

test('kunci show, rencana & library tersimpan ke disk', async () => {
  await api('plan', { name: 'Uji', start: '19:00', end: '22:00' });
  await api('show_save', {});
  await api('lock', { on: true });
  const del = await api('timer_delete', { id: (await state()).rundown[0].id });
  assert.equal(del.ok, false);
  await api('lock', { on: false });
  await sleep(700);
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(disk.plan.name, 'Uji');
  assert.equal(disk.shows.length, 1);
});
