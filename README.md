# Stage Timer — MATADOR TV

Timer panggung berbasis web untuk **time keeper & show director** di FOH. Ada dua cara pakai:

- **Versi online**: <https://matador-stage-timer.web.app>. Tanpa instalasi, perangkat cukup terhubung ke internet. Lihat [bagian 9](#9-versi-online-firebase).
- **Server lokal** (di bawah): jalan **tanpa internet** (cukup Wi‑Fi/LAN venue), dengan QLab lewat OSC dan konversi Office.

| Halaman | Alamat | Untuk |
|---|---|---|
| Beranda | `http://IP:3000/` | Pilih fungsi perangkat + QR untuk HP/layar |
| **Controller FOH** | `http://IP:3000/controller` | Operator: rundown, mulai/jeda, ubah waktu, pesan, dokumen |
| **Layar Panggung** | `http://IP:3000/display` | TV / monitor panggung (confidence monitor) |
| **Remote HP** | `http://IP:3000/hp` | Kirim pesan & kontrol dari HP |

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
- **Layar panggung**: mode **Malam / Siang / Otomatis** (siang 06:00–18:00), **kecerahan**, Flash, Blackout, ON AIR, Jam besar.
- **Jam** mengikuti waktu nyata zona lokasi (WIB / WITA / WIT / luar negeri) — atur di ⚙ Pengaturan.
  Semua layar disinkronkan ke jam server, jadi detiknya sama persis.

### Pintasan keyboard (controller)

| Tombol | Fungsi | Tombol | Fungsi |
|---|---|---|---|
| Spasi | Mulai / jeda | B | Blackout |
| ← → | Timer sebelumnya / berikutnya | D | Siang / malam |
| R | Ulang timer | O | ON AIR |
| + / − | Tambah / kurangi 1 menit | J | Jam besar |
| M | Ketik pesan | F | Flash |
| Esc | Sembunyikan pesan | PgUp / PgDn | Halaman dokumen (clicker presentasi) |

## 3. Layar panggung

Buka `/display` di TV/laptop panggung → **klik sekali** untuk layar penuh.
Matikan *sleep / screen saver* di perangkat layar. Jika koneksi putus, timer tetap berjalan
dan muncul tanda **OFFLINE** kecil; layar menyambung ulang sendiri.

### Gaya tampilan

Di controller: **Layar panggung → Gaya tampilan**. Semua perubahan langsung terlihat di preview dan di layar.

- **Angka timer**: warna, ukuran (30–100%), tebal/normal, warna kuning & merah sendiri.
- **Teks & latar**: warna khusus, atau ikut mode siang/malam.
- **Bingkai**: tanpa / warna tetap / *ikut status* (hijau saat jalan, kuning, merah saat waktu hampir habis), tebal bisa diatur.
- **Logo & nama**: nama acara + logo acara (kiri atas), nama tim show + logo tim (kanan atas), ukuran logo.
  Logo boleh PNG/JPG/WebP/SVG; otomatis diperkecil.
- **Jam realtime**: tampil/sembunyi, dengan/tanpa detik, label zona (WIB), 24/12 jam, ukuran, warna,
  zona waktu, dan **koreksi jam** (± detik/menit) bila jam venue berbeda dari jam internet.
- *Kembalikan gaya bawaan* mengembalikan warna/ukuran/bingkai/jam; nama, logo & zona tetap.

## 4. Dokumen, presentasi & lirik (PDF, PowerPoint, Word, Excel, gambar, .txt)

Upload dari controller mana pun (tombol *Upload* atau tarik file ke halaman), lalu **Tampilkan**.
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
| `/doc/show 1` | `/api/doc/show?index=1` | Tampilkan dokumen no. 1 |
| `/doc/next` · `/doc/prev` | `/api/doc/next` · `/api/doc/prev` | Slide berikutnya / sebelumnya |
| `/doc/page 5` | `/api/doc/page?page=5` | Lompat ke halaman 5 |
| `/doc/hide` | `/api/doc/hide` | Kembali ke timer |

Status langsung (JSON) untuk aplikasi lain: `GET /api/status`.
Tabel yang sama (dengan IP Anda, bisa diklik untuk menyalin) ada di ⚙ **Pengaturan → QLab & API**.
Bitfocus Companion / Stream Deck: pakai modul *Generic HTTP* dengan URL di atas.

## 6. Integrasi stagetimer.io

⚙ Pengaturan → **stagetimer.io**: isi *Room ID* dan *API key* (dari room stagetimer.io → API).
Setiap mulai/jeda/ulang/pindah timer, tambah waktu, pesan, flash dan blackout ikut diteruskan ke room tersebut —
berguna untuk layar cadangan atau remote lewat internet. Buat rundown dengan urutan yang sama di sana.
Butuh internet; jika gagal, statusnya tampil di dialog dan show lokal tetap jalan.

## 7. Keamanan & pengaturan lanjutan

Jalankan dengan variabel lingkungan bila perlu:

```bash
PIN=1234 node server.js          # perangkat lain harus memasukkan PIN untuk mengontrol
PORT=8080 OSC_PORT=9000 node server.js
```

- Layar panggung hanya menampilkan (tidak butuh PIN). OSC dari QLab tidak memakai PIN.
- Di Pengaturan → Umum, kontrol dari HP bisa dimatikan (HP tinggal bisa kirim pesan).
- Rundown, pesan cepat, pengaturan, dan dokumen tersimpan di folder `data/`
  (timer yang sedang jalan tetap jalan walau server di-restart).

## 8. Akses dari luar jaringan (opsional)

Server lokal dirancang untuk jaringan lokal venue (paling stabil untuk show).
Jika perlu dibuka dari luar, pakai **versi online** (bagian 9), VPN seperti Tailscale, atau integrasi stagetimer.io di atas.
Jangan membuka port server langsung ke internet tanpa PIN.

## 9. Versi online (Firebase)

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
- Integrasi stagetimer.io & PIN hanya ada di server lokal.

### Offline & sinyal venue

- **Sinyal putus di tengah show**: layar terus menghitung dan menampilkan tanda OFFLINE. Perintah dari
  controller yang sudah tersambung sebelumnya disimpan dan dikirim otomatis begitu sinyal kembali.
- **Membuka halaman tanpa internet**: setelah pernah dibuka sekali, controller, layar & HP tetap bisa dibuka
  (aplikasi disimpan di perangkat). Tampil salinan terakhir; dokumen, lirik & logo yang pernah tampil ikut tersimpan.
- **Internet venue tidak bisa diandalkan sama sekali**: pakai server lokal (`start.command`, tanpa internet).
  Di controller lokal buka **Pengaturan → Offline & online**, tempel link *Controller* versi online, lalu
  **Ambil dari online**: rundown, pesan cepat, dokumen, lirik, logo & gaya layar ikut pindah.
  **Kirim ke online** melakukan sebaliknya.
- **Hapus ruang** (Pengaturan → Offline & online) menghapus seluruh isi ruang dari internet setelah show.

### Deploy ulang (pengembang)

Project Firebase: `matador-stage-timer` (terpisah dari project lain; dikunci di `.firebaserc`).

```bash
firebase deploy --project matador-stage-timer          # hosting + aturan database
```

Aturan keamanan ada di `database.rules.json`. Kunci ruang tidak pernah bisa dibaca; setiap penulisan
harus menyertakan bukti kunci di permintaan yang sama, sehingga link layar tidak bisa mengubah apa pun.
Logika timer dipakai bersama oleh server lokal dan versi online (`public/js/engine.js`).

---

Komponen pihak ketiga: [PDF.js](https://github.com/mozilla/pdf.js) 4.10.38 (Apache-2.0) di `public/vendor/pdfjs`.
