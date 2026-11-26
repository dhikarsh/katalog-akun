# Katalog Akun

Web katalog penjualan akun sosial media (TikTok, YouTube, Instagram, dll.) ala e-commerce, dibuat sesuai PRD tim.
Pembayaran memakai **QRIS manual**: Anda mengunggah gambar QRIS sendiri, pembeli membayar lalu mengunggah bukti, dan Anda mengonfirmasi dari panel admin.

## Menjalankan

Butuh Node.js 22.13 atau lebih baru. Tidak perlu database terpisah (SQLite bawaan Node).

```bash
npm install
cp .env.example .env        # isi SESSION_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
node --env-file=.env src/server.js
```

Buka `http://localhost:3000` untuk katalog dan `http://localhost:3000/admin` untuk panel admin.
Admin pertama dibuat otomatis dari `ADMIN_EMAIL` dan `ADMIN_PASSWORD`. Untuk membuat atau mengganti sandi admin kapan saja:

```bash
npm run create-admin -- email@contoh.com "kata-sandi-min-10"
```

Opsional: `npm run seed` mengisi 6 akun contoh untuk melihat tampilan (hapus sebelum dipakai sungguhan).
Tes otomatis: `npm test`.

## Langkah pertama setelah login

1. **Pengaturan**: isi nama toko, nomor WhatsApp admin, unggah **gambar QRIS**, dan isi info rekening bila menerima transfer bank.
2. **Akun**: tambah listing (platform, judul, harga, followers, niche, umur akun, monetisasi, deskripsi, gambar).
3. Cek **Pesanan** secara berkala. Pesanan dengan bukti masuk muncul di dasbor.

## Alur pembelian

1. Pembeli memilih akun dan mengisi nama plus WhatsApp atau email. Tidak perlu registrasi.
2. Akun otomatis ditahan 30 menit (status Dipesan). Dua pembeli tidak bisa memesan akun yang sama.
3. Halaman pesanan menampilkan QRIS dan info bank, total bayar, dan form unggah bukti.
4. Setelah bukti diunggah, akun ditahan 12 jam supaya Anda sempat memeriksa mutasi.
5. Admin membuka pesanan, mencocokkan nominal, lalu **Konfirmasi lunas** (akun menjadi Terjual) atau **Tolak** (akun kembali Tersedia).
6. Admin mengirim data akun lewat WhatsApp atau email, lalu menekan **Tandai sudah dikirim**.

Pesanan tanpa pembayaran otomatis kedaluwarsa dan akunnya kembali Tersedia.

**Kode unik:** total bayar ditambah angka acak Rp1 sampai Rp999 agar setiap transfer mudah dicocokkan di mutasi, karena QRIS statis tidak membawa nomor pesanan. Matikan dengan `UNIQUE_CODE=0`.

## Sesuai PRD

| PRD | Status |
|---|---|
| Katalog, filter platform dan harga, pencarian | Ada, ditambah pengurutan |
| Detail akun dengan gambar dan spesifikasi | Ada, galeri banyak gambar |
| Checkout QRIS dan transfer | Ada, **manual** (bukan gateway) sesuai permintaan Anda |
| Login admin, sesi aman | Ada: bcrypt, cookie HttpOnly, CSRF, batas percobaan login |
| Admin CRUD listing dan upload gambar | Ada, tolak non-gambar dan di atas 5 MB |
| Admin daftar pesanan dan ubah status | Ada, plus lihat bukti bayar |
| Reservasi 30 menit, anti jual ganda | Ada, atomik di database |
| Dasbor ringkas | Ada |
| Notifikasi email atau WhatsApp otomatis | **Belum.** Ada tombol chat WhatsApp ke pembeli di halaman pesanan admin |
| Webhook gateway | **Tidak dipakai** karena pembayaran manual. Konfirmasi dilakukan admin |
| Kredensial tidak pernah tampil atau disimpan | Terpenuhi: sistem tidak punya kolom kredensial |

Hal yang berbeda dari PRD karena pembayaran manual: kriteria "status Lunas otomatis dalam 1 menit" tidak berlaku. Gantinya, pesanan lunas setelah Anda konfirmasi.

## Produksi

- Jalankan **satu proses saja** (jangan cluster), di belakang Nginx dengan HTTPS.
- Isi `COOKIE_SECURE=1` dan `TRUST_PROXY=1`, `SESSION_SECRET` panjang, dan `NODE_ENV=production`.
- Nginx: set `client_max_body_size 10m;`. Jalankan dengan pm2 atau systemd.
- **Backup** folder `DATA_DIR` (default `./data`) secara rutin. Isinya database `app.db`, gambar, dan bukti bayar. Contoh: `sqlite3 data/app.db ".backup backup.db"` lalu salin folder `data/pub` dan `data/proofs`.
- Bukti bayar hanya bisa dibuka admin. Gambar akun dan QRIS bersifat publik.

## Risiko yang perlu Anda putuskan

Jual-beli akun TikTok dan YouTube melanggar ketentuan layanan platform tersebut, sehingga akun yang dijual berisiko diambil kembali atau dibekukan. Pembeli bisa menuntut pengembalian dana. Siapkan syarat garansi dan kebijakan refund, dan konsultasikan ke penasihat hukum sebelum berjualan. Pembayaran manual menghindari penolakan merchant gateway, tetapi tidak menghilangkan risiko ini.

## Struktur

```
src/server.js        aplikasi, keamanan header, sesi
src/db.js            skema SQLite, expiry reservasi
src/routes/public.js katalog, detail, checkout, halaman pesanan, unggah bukti
src/routes/admin.js  login, akun, pesanan, pengaturan
views/ public/       tampilan (EJS + CSS)
scripts/             create-admin, seed
test/                tes otomatis (14 skenario)
```
