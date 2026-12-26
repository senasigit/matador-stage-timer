# Matador Show — aplikasi team show MATADOR TV

Aplikasi utama untuk **time keeper & show director** di FOH. Isinya beberapa **modul** yang memakai data show
yang sama (satu ruang), jadi perubahan di satu modul langsung terlihat di modul lain:

| Modul | Untuk |
|---|---|
| **Stage Timer** | Controller FOH: rundown, timer, pesan, layar panggung, video, dokumen, QLab |
| **Rundown & Produksi** | Menyusun rundown seperti spreadsheet, impor Excel / Google Sheets, library show, ekspor PDF/Excel, laporan show, cadangan |
| **Backstage kru** | Jadwal hidup untuk kru (hanya lihat): segmen sekarang, berikutnya, PIC, catatan, perkiraan jam, telat / lebih cepat |
| **Script MC** | Naskah MC per segmen (ucapan MC, cue `>> … <<`, aba-aba `>>>`), impor & ekspor Word A5 / PDF, tampilan baca untuk MC di tablet / HP |

Ada tiga cara pakai:

- **Aplikasi Mac / Windows** (disarankan untuk show): layar panggung otomatis layar penuh di monitor kedua,
  jalan tanpa internet, ikut ter-update sendiri. Lihat [bagian 9](#9-aplikasi-mac--windows).
- **Versi online**: <https://matador-stage-timer.web.app>. Tanpa instalasi, perangkat cukup terhubung ke internet. Lihat [bagian 8](#8-versi-online-firebase).
- **Server lokal** (di bawah): jalan **tanpa internet** (cukup Wi‑Fi/LAN venue), dengan QLab lewat OSC dan konversi Office.

**Wajib login Google.** Versi online dan aplikasi hanya bisa dipakai oleh email yang terdaftar sebagai kru
(lihat [Akun & akses kru](#akun--akses-kru)). Perangkat lain di jaringan lokal hanya tersambung lewat link / QR
dari tombol **Hubungkan HP** (link memuat kunci akses).

| Halaman | Alamat | Untuk |
|---|---|---|
| Beranda | `http://IP:3000/` | Pilih modul / fungsi perangkat + QR untuk HP/layar |
| **Controller FOH** | `http://IP:3000/controller` | Operator: rundown, mulai/jeda, ubah waktu, pesan, dokumen |
| **Rundown & Produksi** | `http://IP:3000/produksi` | Susun rundown, impor/ekspor, library, laporan, cadangan |
| **Backstage kru** | `http://IP:3000/backstage` (atau `/kru`) | Jadwal hidup untuk kru, hanya lihat |
| **Script MC** | `http://IP:3000/script` | Menulis / mengedit naskah MC per segmen |
| **Tampilan MC** | `http://IP:3000/mc` | Naskah besar untuk MC di tablet / HP, hanya lihat |
| **Layar Panggung** | `http://IP:3000/display` | TV / monitor panggung (confidence monitor) |
| **Remote HP** | `http://IP:3000/hp` | Kirim pesan & kontrol dari HP |
| Share layar | `http://IP:3000/share` | Laptop presentasi mengirim layarnya ke panggung |

Alamat IP lengkap muncul di jendela server dan di tombol **Hubungkan HP** pada controller (lengkap dengan QR).

---

## 1. Menjalankan

1. Pasang **Node.js LTS** sekali saja: <https://nodejs.org>
2. Mac: klik dua kali **`start.command`** — controller otomatis terbuka di browser.
   (Pertama kali, jika macOS menolak: klik kanan → *Open* → *Open*.)
   Windows: klik dua kali **`start.bat`**.
   Manual: `node server.js`
3. Biarkan jendela server terbuka selama show.

Semua perangkat (laptop FOH, layar panggung, HP, Mac QLab) harus di **jaringan yang sama**.
Untuk show, pakai kabel LAN / router sendiri bila memungkinkan dan beri IP tetap ke komputer server.

## 2. Alur pakai saat show

- **Rundown**: klik *Tambah timer*. Jenis timer:
  - *Hitung mundur* — durasi segmen (ketik `5` = 5 menit, atau `5:30`, `1:00:00`)
  - *Hitung maju* — stopwatch, dengan batas waktu opsional
  - *Sampai jam…* — menghitung mundur ke jam tertentu (mis. siaran selesai 21:00)
- Warna otomatis: **putih → kuning → merah**, lalu **+00:12 LEWAT WAKTU** dengan bingkai merah berdenyut.
  Batas kuning/merah bisa diatur per timer.
- **Berikutnya** saat timer sedang jalan → timer berikutnya langsung mulai (alur show tidak putus).
- Panel kanan atas menunjukkan **perkiraan jam selesai segmen** dan **akhir show**.
- **Pesan ke panggung**: ketik lalu Enter, atau klik pesan cepat. Warna & kedip bisa dipilih.
- **Panel Layar · Video · Dokumen** (kanan bawah): satu panel bertab supaya seluruh controller muat di satu layar laptop
  tanpa scroll. Titik merah di tab = sedang tampil di panggung (blackout / on air, video, dokumen).
- **Tab Layar**: mode **Malam / Siang / Otomatis** (siang 06:00–18:00), **kecerahan**, Flash, Blackout, ON AIR, Jam besar, **Hanya pesan** (timer disembunyikan di layar panggung, yang tampil hanya pesan dalam huruf besar; klik lagi untuk kembali ke timer).
- **Jam** mengikuti waktu nyata zona lokasi (WIB / WITA / WIT / luar negeri) — atur di ⚙ Pengaturan.
  Semua layar disinkronkan ke jam server, jadi detiknya sama persis.

### Pintasan keyboard (controller)

Daftar lengkap juga ada di tombol ⌨ di header controller.

| Tombol | Fungsi | Tombol | Fungsi |
|---|---|---|---|
| Spasi | Mulai / jeda | B | Blackout |
| ← → | Timer sebelumnya / berikutnya | D | Siang / malam |
| R | Ulang timer | O | ON AIR |
| + / − | Tambah / kurangi 1 menit | J | Jam besar |
| M | Ketik pesan | F | Flash |
| Esc | Sembunyikan pesan | PgUp / PgDn | Halaman dokumen (clicker presentasi) |
| ⌘Z / Ctrl+Z | Batalkan perubahan terakhir | T | Hanya pesan (timer disembunyikan) |

### Rundown & Produksi (modul terpisah)

Tombol **Produksi** di judul rundown (atau kartu di Beranda) membuka modul ini di tab baru, supaya controller
timer tetap bersih. Semua perubahan langsung tersinkron ke controller, layar, HP dan Backstage.

- **Rundown** — tabel seperti spreadsheet: *Jam mulai rencana*, judul, durasi, jenis, pengisi, **PIC**, **catatan**
  (catatan hanya untuk FOH & kru, tidak tampil di panggung). Kolom **Perkiraan** menghitung jam mulai
  sebenarnya dari posisi show saat ini.
- **Show** — nama show, **jam mulai** dan **batas akhir / curfew**. Controller menampilkan
  **TELAT +MM:SS / LEBIH CEPAT / TEPAT WAKTU** dibanding rencana, dan peringatan saat perkiraan akhir show
  melewati batas akhir. **Library**: simpan show / template, lalu buka lagi kapan saja (maks. 40).
  **Ekspor** rundown ke Excel, PDF (cetak) atau file `.json`.
- **Impor** — tempel dari Excel / Google Sheets, unggah `.xlsx` / `.csv`, atau tempel link Google Sheets publik.
  Kolom (judul, jam, durasi, pengisi, PIC, catatan) dikenali otomatis dan bisa diubah. Untuk file production
  guide dengan banyak sheet, sheet rundown dipilih otomatis. Baris *curfew / cut mutlak* menjadi batas akhir.
- **Laporan** — rekap setelah show: jam mulai & selesai, rencana vs aktual per segmen, selisih total.
  Ekspor ke Excel atau PDF.
- **Cadangan** — 30 versi terakhir disimpan otomatis di browser. Pulihkan dengan satu klik.

### Script MC (modul terpisah)

Naskah MC disimpan **di tiap segmen rundown**, jadi ikut tersinkron, ikut tersimpan di library show & cadangan,
dan ikut pindah bila urutan segmen diubah. Format mengikuti gaya kartu MC:

| Jenis baris | Contoh | Tampil |
|---|---|---|
| Ucapan MC | `MC 1 :` SELAMAT MALAM/ APA KABAR// | huruf kapital; `/` jeda pendek, `//` jeda panjang |
| Cue teknis | `>> BUMPER KV <<` | merah, di tengah |
| Aba-aba | `>>>MC ON STAGE` | tebal |
| Catatan | `(NOTE : RESERVOIR DIBACA RESERVOAR)` | miring |

- **Editor** (`/script`): pilih segmen di kiri (bisa *Ikuti live*), tambah baris, ⌘/Ctrl+Enter baris baru,
  ⌘/Ctrl+Z batalkan. Tersimpan otomatis, **tetap bisa diedit saat show dikunci**. *Kartu MC* = pratinjau cetak.
- **Impor naskah**: tempel dari Word / Google Docs / WhatsApp, atau pilih file `.docx` / `.txt`. Judul segmen bernomor
  (`3. INDONESIA RAYA - (08.20-08.30 - DUR: 10')`) dipasangkan otomatis ke segmen rundown; judul yang belum ada
  menjadi segmen baru. Daftar bernomor di dalam naskah (mis. daftar VIP) tidak dianggap segmen.
- **Ekspor**: Word (`.docx`, A5 landscape, Times New Roman 12, satu segmen per halaman), PDF (cetak), atau salin
  sebagai teks (untuk WhatsApp / Claude). Header naskah memakai **Info acara** (nama acara, tempat, tanggal).
- **Tampilan MC** (`/mc`, QR di *Hubungkan HP* dan Beranda): naskah segmen yang sedang jalan dengan huruf besar,
  sisa waktu, pesan FOH, dan naskah segmen berikutnya. Tombol ◀ ▶ untuk membaca segmen lain, **LIVE** untuk kembali,
  A− / A+ ukuran huruf, latar terang / gelap, mode cermin untuk teleprompter. Layar tetap menyala.

Fitur pengaman di controller:
- **Kunci show** (ikon gembok): rundown & dokumen tidak bisa diubah / dihapus tidak sengaja saat show.
  Timer, pesan dan layar tetap bisa dikontrol.
- **Batalkan** (⌘Z / Ctrl+Z, atau tombol *Batalkan* yang muncul sesudah hapus / reset / impor).
- **Peringatan layar panggung terputus**: banner merah + bunyi bila semua layar panggung hilang koneksi.

## 3. Layar panggung

Buka `/display` di TV/laptop panggung → **klik sekali** untuk layar penuh.
Matikan *sleep / screen saver* di perangkat layar. Jika koneksi putus, timer tetap berjalan
dan muncul tanda **OFFLINE** kecil; layar menyambung ulang sendiri.

### Gaya tampilan

Di controller: panel **Layar → Gaya**. Semua perubahan langsung terlihat di preview dan di layar.

- **Angka timer**: warna, ukuran (30–100%), tebal/normal, warna kuning & merah sendiri.
- **Waktu habis**: tulisan besar **TIMES UP!** saat waktu habis (bisa diganti, mis. *WAKTU HABIS*, maks. 40 huruf,
  atau dimatikan). Hitungan lewat waktu (merah, `+00:12`) tetap tampil di bawahnya; di mode *Video + timer*
  dan saat dokumen tampil, tulisan ini menggantikan judul di kotak timer kecil.
- **Teks & latar**: warna khusus, atau ikut mode siang/malam.
- **Bingkai**: tanpa / warna tetap / *ikut status* (hijau saat jalan, kuning, merah saat waktu hampir habis), tebal bisa diatur.
- **Logo & nama**: nama acara + logo acara (kiri atas), nama tim show + logo tim (kanan atas), ukuran logo.
  Logo boleh PNG/JPG/WebP/SVG; otomatis diperkecil.
- **Jam realtime**: tampil/sembunyi, dengan/tanpa detik, label zona (WIB), 24/12 jam, ukuran, warna,
  zona waktu, dan **koreksi jam** (± detik/menit) bila jam venue berbeda dari jam internet.
- *Kembalikan gaya bawaan* mengembalikan warna/ukuran/bingkai/jam; nama, logo & zona tetap.

### Video: kamera, capture card HDMI & share layar laptop

Tab **Video** di panel kanan bawah controller (juga tombol *Timer / Video / Video + timer* di HP):

- **Timer**: tampilan timer biasa. **Sumber video**: layar panggung menampilkan video penuh.
  **Video + timer**: video penuh dengan timer kecil di atasnya. Letak (9 posisi), ukuran, kotak latar,
  judul segmen dan *Utuh / Penuh layar* bisa diatur.
- **Kamera / capture card HDMI** (mis. laptop presentasi → kabel HDMI → capture card USB): colok ke komputer
  yang menjalankan **layar panggung**, klik *Cari kamera / capture card*, lalu pilih. Butuh aplikasi desktop,
  versi online (https), atau layar yang dibuka di komputer FOH sendiri.
- **Share layar lewat jaringan** (tanpa kabel): di laptop presentasi buka link **Share layar laptop**
  (tombol Hubungkan HP), klik *Bagikan layar*, pilih layar PowerPoint. Laptop itu muncul di daftar sumber.
  Di jaringan lokal, browser hanya mengizinkan share dari https / aplikasi: pakai versi online, atau pasang
  aplikasi di laptop presentasi → menu **Bagikan layar → Bagikan layar laptop ini**, lalu tempel link tadi.
- QLab / API: `/video/layout timer|source|mix`.
- **Preview di HP**: Remote HP menampilkan timer & pesan persis seperti di layar panggung (warna, TIMES UP!,
  logo, jam). Sumber video dan dokumen sengaja tidak ditayangkan di HP supaya angka tetap besar dan terbaca
  (dan hemat kuota). Ketuk preview untuk layar penuh, ketuk lagi untuk kembali.
- **Preview controller di laptop lain**: video kamera / capture card diteruskan dari komputer **layar panggung**
  (harus terbuka), lewat Wi-Fi venue maupun lewat internet. Maks. 8 preview video sekaligus.

## 4. Dokumen, presentasi & lirik (PDF, PowerPoint, Word, Excel, gambar, .txt)

Upload dari controller mana pun (tab **Dokumen** → tombol *Upload*, atau tarik file ke halaman), lalu **Tampilkan**.
Slide/halaman bisa dipindah dari:
- laptop controller lain (buka `/controller` di laptop operator dokumen),
- **clicker presentasi** yang terhubung ke laptop controller (PageUp/PageDown),
- Remote HP,
- QLab / Companion (`/doc/next`, `/doc/prev`, `/doc/page 5`).

Controller menampilkan thumbnail **halaman sekarang & berikutnya**. Opsi *Timer kecil di pojok*
menjaga host tetap melihat sisa waktu selama slide tampil. Pesan tetap muncul di atas slide.

- **PDF & gambar** (JPG/PNG/WebP/GIF) langsung tampil.
- **Word / Excel / PowerPoint** dikonversi otomatis ke PDF **jika** di komputer server terpasang
  **LibreOffice** (gratis, <https://www.libreoffice.org>) atau Keynote/Pages/Numbers.
  Tanpa itu: di Office pilih *File → Save As → PDF*, lalu upload PDF-nya.
- Animasi/transisi PowerPoint dan video di dalam slide tidak ikut (yang tampil adalah halamannya).

**Lirik lagu**: klik **Buat lirik** untuk menulis langsung, atau upload file **.txt**. Pisahkan tiap slide
dengan **baris kosong** atau baris `---`. Di layar, tiap bait tampil besar di tengah; pindah bait dengan
PageDown / clicker / HP / QLab `/doc/next` seperti slide. Lirik bisa diedit kapan saja (ikon pensil).
Lirik dalam bentuk gambar cukup di-upload sebagai gambar.

**Menghapus file**: ikon tempat sampah menghapus satu item, **Hapus semua** mengosongkan daftar.
File-nya ikut dihapus dari penyimpanan (folder `data/media` atau database online) supaya memori lega.
Di bawah daftar terlihat jumlah item & ukuran yang terpakai.

## 5. Trigger dari QLab

**OSC (disarankan)** — server mendengarkan **UDP port 7777**.
1. QLab → *Workspace Settings → Network* → patch baru: tipe **OSC**, protokol **UDP**,
   tujuan **IP komputer server** (atau `127.0.0.1` jika satu Mac) port **7777**.
2. Tambah **Network Cue**, pilih patch, isi pesan OSC, mis. `/timer/start`.

**Alternatif** — *Script Cue*: `do shell script "curl -s 'http://127.0.0.1:3000/api/start'"`

| OSC | HTTP | Fungsi |
|---|---|---|
| `/timer/start` | `/api/start` | Mulai / lanjutkan |
| `/timer/start 3` | `/api/start?index=3` | Mulai timer no. 3 dari awal |
| `/timer/pause` · `/timer/toggle` | `/api/pause` · `/api/toggle` | Jeda · mulai↔jeda |
| `/timer/reset` | `/api/reset` | Ulang |
| `/timer/next` · `/timer/prev` | `/api/next` · `/api/prev` | Pindah timer |
| `/timer/load 2` | `/api/load?index=2` | Pilih timer no. 2 tanpa mulai |
| `/timer/add 60` · `/timer/sub 30` | `/api/add?seconds=60` | Tambah / kurangi waktu (`60`, `1m`, `1:00`) |
| `/timer/set "5:00"` | `/api/set?time=5:00` | Ubah durasi timer aktif |
| `/message "WRAP UP" "red"` | `/api/message?text=WRAP%20UP&color=red` | Tampilkan pesan (white/yellow/green/red) |
| `/message/hide` | `/api/message/hide` | Sembunyikan pesan |
| `/display/flash` | `/api/flash` | Kedipkan layar |
| `/display/blackout 1` | `/api/blackout?on=1` | Blackout (0 = mati, kosong = bolak-balik) |
| `/display/onair 1` | `/api/onair?on=1` | ON AIR |
| `/display/theme day` | `/api/theme?value=day` | `day` / `night` / `auto` / `toggle` |
| `/display/brightness 70` | `/api/brightness?value=70` | Kecerahan 5–100 |
| `/display/view clock` | `/api/view?value=clock` | Jam besar / `timer` |
| `/display/view message` | `/api/view?value=message` | Hanya pesan, tanpa timer (`message_toggle` = bolak-balik) |
| `/doc/show 1` | `/api/doc/show?index=1` | Tampilkan dokumen no. 1 |
| `/doc/next` · `/doc/prev` | `/api/doc/next` · `/api/doc/prev` | Slide berikutnya / sebelumnya |
| `/doc/page 5` | `/api/doc/page?page=5` | Lompat ke halaman 5 |
| `/doc/hide` | `/api/doc/hide` | Kembali ke timer |

Status langsung (JSON) untuk aplikasi lain: `GET /api/status`.
Tabel yang sama (dengan IP Anda, bisa diklik untuk menyalin) ada di ⚙ **Pengaturan → QLab & API**.
Bitfocus Companion / Stream Deck: pakai modul *Generic HTTP* dengan URL di atas.

## 6. Keamanan & pengaturan lanjutan

Jalankan dengan variabel lingkungan bila perlu:

```bash
PIN=1234 node server.js          # perangkat lain harus memasukkan PIN untuk mengontrol
PORT=8080 OSC_PORT=9000 node server.js
```

- Perangkat lain di jaringan wajib memakai link berisi kunci (`#k=…`) dari tombol **Hubungkan HP**.
  Pengaturan → **Akun & akses** → *Ganti kunci akses perangkat* bila link pernah tersebar.
  Komputer server sendiri (localhost) dan QLab (OSC) tidak perlu kunci.
- Layar panggung hanya menampilkan (tidak butuh PIN). OSC dari QLab tidak memakai PIN.
- Di Pengaturan → Umum, kontrol dari HP bisa dimatikan (HP tinggal bisa kirim pesan).
- Rundown, pesan cepat, pengaturan, dan dokumen tersimpan di folder `data/`
  (timer yang sedang jalan tetap jalan walau server di-restart).

## 7. Akses dari luar jaringan (opsional)

Server lokal dirancang untuk jaringan lokal venue (paling stabil untuk show).
Jika perlu dibuka dari luar, pakai **versi online** (bagian 8) atau VPN seperti Tailscale.
Jangan membuka port server langsung ke internet tanpa PIN.

## 8. Versi online (Firebase)

Buka <https://matador-stage-timer.web.app>, lalu klik **Buat ruang show**. Controller langsung terbuka.
Satu show = satu **ruang**. Di controller, tombol **Hubungkan HP** memberi tiga link + QR:

| Link | Isi | Bisa apa |
|---|---|---|
| **Layar panggung** | `/display#r=RUANG` | Hanya melihat |
| **Remote HP** | `/hp#r=RUANG&k=KUNCI` | Kirim pesan & kontrol (sesuai pengaturan) |
| **Controller lain** | `/controller#r=RUANG&k=KUNCI` | Kontrol penuh |

Link yang memuat `k=` adalah kunci kontrol, jadi bagikan hanya ke kru. Laptop FOH mengingat ruangnya,
jadi membuka `/controller` lagi kembali ke ruang yang sama. Ruang baru bisa dibuat dari halaman awal.

**QLab di versi online** memakai *Script Cue* (bukan OSC). Perintah siap salin ada di Pengaturan → **QLab & API**, contoh:

```applescript
do shell script "curl -s -X POST -d '{\"a\":\"next\",\"t\":{\".sv\":\"timestamp\"}}' 'https://…firebasedatabase.app/cmd/RUANG/KUNCI.json'"
```

Perintah ini diteruskan oleh controller yang sedang terbuka (jeda ± 0,3–1 detik). Companion / Stream Deck
bisa mengirim HTTP POST yang sama.

**Batasan versi online** (pakai server lokal bila butuh ini):

- Perlu internet di semua perangkat, termasuk Mac QLab.
- QLab tidak bisa memakai OSC langsung, hanya Script Cue, dan controller harus terbuka.
- Dokumen: PDF & gambar maks 25 MB per file. Word / Excel / PowerPoint perlu disimpan sebagai PDF dulu.
- PIN hanya ada di server lokal.

### Akun & akses kru

- Semua halaman versi online (controller, layar, HP, share) meminta **login Google**. Hanya email kru yang
  terdaftar yang bisa masuk; orang lain melihat "Akun belum diizinkan" walaupun punya link.
- **Admin** menambah / menghapus email kru di **Pengaturan → Akun & akses**.
  Admin ditetapkan oleh pengembang lewat Firebase CLI (`admins/<email dengan . diganti ,>` = `true`).
- Akses yang sudah dicek diingat 30 hari di perangkat, jadi layar tetap bisa dibuka saat internet putus.
- Aplikasi desktop login sekali lewat browser (tombol *Masuk dengan Google*), lalu bisa dipakai offline 30 hari.

### Offline & sinyal venue

- **Sinyal putus di tengah show**: layar terus menghitung dan menampilkan tanda OFFLINE. Perintah dari
  controller yang sudah tersambung sebelumnya disimpan dan dikirim otomatis begitu sinyal kembali.
- **Membuka halaman tanpa internet**: setelah pernah dibuka sekali, controller, layar & HP tetap bisa dibuka
  (aplikasi disimpan di perangkat). Tampil salinan terakhir; dokumen, lirik & logo yang pernah tampil ikut tersimpan.
- **Internet venue tidak bisa diandalkan sama sekali**: pakai aplikasi Mac / Windows (bagian 9). Aplikasi
  jalan penuh tanpa internet dan otomatis tersinkron dengan ruang online saat internet ada.
- **Hapus ruang** (Pengaturan → Offline & online) menghapus seluruh isi ruang dari internet setelah show.

### Deploy ulang (pengembang)

Project Firebase: `matador-stage-timer` (terpisah dari project lain; dikunci di `.firebaserc`).

```bash
firebase deploy --project matador-stage-timer          # hosting + aturan database + paket update aplikasi
```

Sebelum deploy, `tools/build-update.js` otomatis membuat paket update aplikasi desktop (`public/app/`),
ditandatangani dengan kunci privat `~/.matador-stage-timer/update-key.pem` (simpan cadangannya, jangan
dimasukkan ke git). Tanpa kunci itu deploy web tetap jalan, hanya aplikasi desktop tidak ikut ter-update.

Uji lokal dengan emulator (butuh Java 11+):

```bash
firebase emulators:start --only auth,database,hosting --project matador-stage-timer
# buka http://localhost:5055 — login memakai akun uji emulator
```

Aturan keamanan ada di `database.rules.json`. Kunci ruang tidak pernah bisa dibaca; setiap penulisan
harus menyertakan bukti kunci di permintaan yang sama, sehingga link layar tidak bisa mengubah apa pun.
Logika timer dipakai bersama oleh server lokal dan versi online (`public/js/engine.js`).

## 9. Aplikasi Mac & Windows

Installer ada di repo publik khusus unduhan (tanpa source code):
<https://github.com/senasigit/matador-stage-timer-downloads/releases/latest>
(`.dmg` untuk Mac Apple Silicon / Intel, macOS 12 Monterey atau lebih baru; `.exe` untuk Windows 10/11).

- **Mac, pertama kali dibuka**: klik kanan → *Open* → *Open*. Di macOS terbaru: Pengaturan Sistem →
  Privasi & Keamanan → *Buka Saja*. Bila muncul "rusak / damaged": jalankan
  `xattr -cr "/Applications/Stage Timer.app"` di Terminal. (Aplikasi belum ditandatangani Apple. Cara
  menyalakan tanda tangan & notarisasi: [desktop/SIGNING.md](desktop/SIGNING.md).)
- **Windows**: bila SmartScreen muncul → *More info* → *Run anyway*.
- **Layar panggung otomatis**: saat aplikasi dibuka atau HDMI / monitor dicolok, layar panggung langsung
  **layar penuh di monitor kedua** (bukan monitor controller). Menu **Layar panggung** untuk memilih
  monitor (diingat), membuka / menutup (⌘⇧D / Ctrl+Shift+D), atau mematikan buka otomatis. Komputer tidak
  tidur selama layar panggung terbuka. Tombol *Buka layar* di controller juga memakai monitor kedua.
- Login Google sekali (browser terbuka, lalu kembali ke aplikasi otomatis).
- Aplikasi menjalankan server lokal (port 3000, QLab OSC 7777), jadi HP / layar lain / QLab di jaringan venue
  bisa tersambung seperti server lokal dan tetap jalan tanpa internet.
- **Sinkron online otomatis**: setelah login, aplikasi otomatis membuat **ruang online** dan menyimpan seluruh
  isi show ke sana (rundown, timer berjalan, pesan, gaya layar, dokumen, lirik, logo, sumber video).
  Perubahan dari aplikasi, versi web, dan HP saling sinkron dalam ± 0,2 detik.
  - **Tanpa internet** aplikasi tetap jalan normal. Layar & HP di Wi-Fi venue tetap tersambung. Perubahan
    dikirim otomatis begitu internet kembali (chip **Online / Offline** di header).
  - Bila bagian yang sama diubah di aplikasi **dan** di web selama internet putus, **isi aplikasi FOH yang dipakai**.
    Bagian lain yang hanya diubah di web tetap diambil.
  - **Hubungkan HP** punya dua pilihan: **Lewat internet** (link versi online, bisa dari Wi-Fi mana saja atau
    data seluler, wajib login Google kru) dan **Wi-Fi venue** (link lokal, tanpa internet).
  - Share layar & sinyal video juga lewat ruang online, jadi laptop presenter di jaringan lain tetap bisa
    tampil di layar panggung (di jaringan seluler yang ketat kadang tidak bisa tersambung).
  - **Pengaturan → Offline & online**: status, *Buka versi web*, *Matikan sinkron*, atau *Pindah ke ruang
    online lain* (tempel link Controller dari versi web, pilih memakai isi ruang online atau isi aplikasi).
  - **Satu ruang untuk aplikasi & web**: tiap akun Google punya satu *ruang aktif*. Membuka versi web tanpa link
    otomatis masuk ke ruang itu; membuka link ruang lain / membuat ruang baru di controller web membuat aplikasi
    (login dengan akun yang sama) ikut pindah, memakai isi ruang web. Aplikasi yang baru dipasang langsung
    bergabung ke ruang aktif akun (isi lokal sebelumnya disimpan sebagai `cadangan-sebelum-gabung-….json`
    di folder data).
  - Jam aplikasi diselaraskan dengan jam server online, jadi hitungan mundur di web / HP sama persis.
- **Update**: setiap `firebase deploy`, aplikasi mengunduh tampilan & fitur terbaru di latar belakang
  (dicek tanda tangan & isinya), lalu memakainya saat aplikasi dibuka lagi atau lewat menu **Bantuan →
  Mulai ulang untuk update**. Tidak pernah memasang sendiri di tengah show. Jika ada perubahan di aplikasinya
  sendiri (folder `desktop/`), aplikasi menampilkan **notifikasi + banner "Versi baru tersedia — Unduh"**
  yang langsung mengunduh installer yang cocok (Mac Apple Silicon / Intel / Windows).
- **Rilis installer baru**: `tools/release-desktop.sh 1.0.3` — menaikkan versi, membuat installer di GitHub
  Actions, menyalin installer ke repo publik `matador-stage-timer-downloads`, lalu `firebase deploy` supaya
  semua aplikasi terpasang mendapat notifikasi unduh.
  Lokal: `cd desktop && npm install && npm run dist:mac`.
- Di browser biasa (tanpa aplikasi), tombol *Buka layar* di Chrome / Edge juga membuka layar panggung
  langsung layar penuh di monitor kedua (izinkan *Pengelolaan jendela* saat diminta).

## 10. Test

```bash
npm test
```

Menguji logika timer & laporan (`engine.js`), impor spreadsheet, jadwal / perkiraan jam, dan server lokal
(halaman modul, HTTP, OSC, penyimpanan).

---

Komponen pihak ketiga: [PDF.js](https://github.com/mozilla/pdf.js) 4.10.38 (Apache-2.0) di `public/vendor/pdfjs`.
