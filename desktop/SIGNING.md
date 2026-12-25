# Tanda tangan & notarisasi Mac (opsional)

Tanpa langkah ini, installer Mac tetap bisa dipakai.
Pembukaan pertama di Mac perlu **klik kanan → Open**, karena aplikasi belum di-notarize Apple.
Setelah langkah ini, aplikasi langsung terbuka dengan klik dua kali, tanpa peringatan.

## Yang dibutuhkan
- Akun **Apple Developer Program** berbayar (USD 99/tahun): https://developer.apple.com/programs/
- Mac dengan Xcode / Keychain Access, untuk membuat sertifikat.

## Langkah (sekali saja)
1. Di developer.apple.com → Certificates, buat sertifikat **Developer ID Application**.
   Unduh sertifikat itu, lalu klik dua kali agar masuk ke Keychain.
2. Di Keychain Access, klik kanan sertifikat → **Export** → simpan sebagai `.p12` dengan password.
3. Ubah file itu ke base64: `base64 -i DeveloperID.p12 | pbcopy`
4. Di appleid.apple.com → Sign-In and Security → **App-Specific Passwords**, buat password untuk "Stage Timer notarize".
5. Catat **Team ID**. Team ID ada di developer.apple.com → Membership.
6. Di GitHub repo `senasigit/matador-stage-timer` → Settings → Secrets and variables → Actions, tambahkan 5 secret ini:

| Secret | Isi |
|---|---|
| `MAC_CERT_P12_BASE64` | hasil langkah 3 |
| `MAC_CERT_PASSWORD` | password file .p12 |
| `APPLE_ID` | email Apple ID developer |
| `APPLE_APP_SPECIFIC_PASSWORD` | hasil langkah 4 |
| `APPLE_TEAM_ID` | Team ID (10 karakter) |

## Setelah itu
Jalankan rilis seperti biasa: `tools/release-desktop.sh <versi>`.

`desktop/scripts/dist-mac.js` mendeteksi secret di atas, lalu otomatis:
- menandatangani aplikasi dengan Developer ID;
- menyalakan hardened runtime, dengan entitlements kamera/mikrofon di `desktop/build/entitlements.mac.plist`;
- mengirim aplikasi ke Apple untuk notarisasi.

Cek konfigurasi tanpa build: `node desktop/scripts/dist-mac.js --print`

Windows (opsional): tanpa sertifikat code-signing, SmartScreen menampilkan peringatan "More info → Run anyway".
Sertifikat Windows (EV/OV) bisa ditambahkan nanti lewat secret `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`.
