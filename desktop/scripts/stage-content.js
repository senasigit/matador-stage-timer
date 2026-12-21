// Menyalin isi aplikasi (server.js + public/) ke desktop/content/ untuk dibundel ke installer.
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(__dirname, '..', 'content');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(OUT, 'server.js'));
fs.cpSync(path.join(ROOT, 'public'), path.join(OUT, 'public'), {
  recursive: true,
  filter: src => {
    const app = path.join(ROOT, 'public', 'app'); // paket update, bukan isi aplikasi
    return !path.basename(src).startsWith('.') && src !== app && !src.startsWith(app + path.sep);
  },
});
fs.writeFileSync(path.join(OUT, 'build.json'), JSON.stringify({ build: Date.now(), bundled: true }));
console.log('[stage] isi aplikasi disalin ke', OUT);
