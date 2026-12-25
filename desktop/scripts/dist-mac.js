// Membuat installer Mac (.dmg Intel & Apple Silicon).
// - Tanpa sertifikat Apple (default): tanda tangan ad-hoc seperti sebelumnya.
// - Dengan sertifikat Developer ID (env CSC_LINK + CSC_KEY_PASSWORD) dan akun notarisasi
//   (APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID): ditandatangani, hardened runtime,
//   lalu di-notarize Apple, jadi pembukaan pertama tidak perlu "klik kanan → Open". Lihat desktop/SIGNING.md
'use strict';
const { build, Platform, Arch } = require('electron-builder');
const pkg = require('../package.json');

// GitHub Actions mengisi secret yang belum dibuat dengan string kosong; electron-builder membaca CSC_LINK kosong
// sebagai path folder → gagal. Hapus variabel kosong supaya build ad-hoc tetap jalan.
for (const k of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
  if (process.env[k] !== undefined && !String(process.env[k]).trim()) delete process.env[k];
}
const signed = !!process.env.CSC_LINK;
const notarize = signed && !!(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID);
const mac = Object.assign({}, pkg.build.mac);
if (signed) {
  delete mac.identity; // ambil identitas dari sertifikat di CSC_LINK
  Object.assign(mac, {
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    notarize,
  });
} else {
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
}
if (process.argv.includes('--print')) { console.log(JSON.stringify({ signed, notarize, mac }, null, 2)); process.exit(0); }
console.log(`[dist-mac] ${signed ? 'Developer ID' : 'ad-hoc'}${notarize ? ' + notarisasi' : ''}`);

build({
  targets: Platform.MAC.createTarget(['dmg'], Arch.x64, Arch.arm64),
  config: Object.assign({}, pkg.build, { mac }),
  publish: 'never',
}).then(files => console.log('[dist-mac] selesai:\n' + files.join('\n')))
  .catch(e => { console.error(e); process.exit(1); });
