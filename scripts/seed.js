// Data contoh untuk mencoba tampilan. Hapus lewat panel admin sebelum dipakai sungguhan.
const { db } = require('../src/db');

if (db.prepare('SELECT COUNT(*) n FROM listings').get().n > 0) {
  console.log('Sudah ada listing, seed dilewati.');
  process.exit(0);
}
const rows = [
  ['tiktok', 'TikTok kuliner, 52 rb followers, siap monetisasi', 1250000, 52300, 'Kuliner', 14, 1, 'Akun fokus resep rumahan. Engagement stabil, konten bersih tanpa strike. Email dan nomor terkait ikut diserahkan.'],
  ['tiktok', 'TikTok fashion hijab, 8 rb followers', 350000, 8100, 'Fashion', 6, 0, 'Akun baru dengan audiens perempuan 18-30 tahun.'],
  ['youtube', 'YouTube gadget, 12 rb subscriber, sudah monetisasi', 4800000, 12400, 'Teknologi', 28, 1, 'Sudah lolos YPP. Watch time 4.000 jam terpenuhi. Channel tanpa copyright strike.'],
  ['youtube', 'YouTube gaming, 3 rb subscriber', 600000, 3050, 'Gaming', 10, 0, 'Channel gaming mobile, belum monetisasi.'],
  ['instagram', 'Instagram travel, 21 rb followers', 1900000, 21000, 'Travel', 36, 0, 'Akun umur 3 tahun dengan feed rapi dan hashtag aktif.'],
  ['facebook', 'Fanpage motivasi, 150 rb followers', 2750000, 150000, 'Motivasi', 48, 0, 'Fanpage tua dengan jangkauan organik tinggi.'],
];
const ins = db.prepare(
  `INSERT INTO listings (platform, title, price, followers, niche, account_age_months, monetized, status, description, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, 'available', ?, ?)`
);
for (const r of rows) ins.run(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], Date.now());
console.log('Seed selesai: ' + rows.length + ' listing contoh.');
