const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const { db, tx, PUB_DIR, PROOF_DIR, getSettings, setSetting } = require('../db');
const U = require('../util');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: U.MAX_UPLOAD, files: 8 } });
const handleUpload = mw => (req, res, next) => mw(req, res, err => {
  if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'Ukuran file maksimal 5 MB.' : 'Upload gagal. Coba lagi.';
  next();
});

const loginLimiter = U.makeLimiter(5, 15 * 60 * 1000);
const DUMMY_HASH = bcrypt.hashSync('dummy-password', 12);

// CSRF: token sesi dikirim lewat query ?_csrf= (juga untuk form multipart).
router.use((req, res, next) => {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(16).toString('hex');
  res.locals.csrf = req.session.csrf;
  res.locals.admin = !!req.session.adminId;
  res.set('Cache-Control', 'no-store');
  next();
});

function csrfCheck(req, res, next) {
  const t = String(req.query._csrf || req.get('x-csrf-token') || '');
  const s = req.session.csrf || '';
  if (s && t.length === s.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(s))) return next();
  res.status(403).render('message', { title: 'Permintaan ditolak', heading: 'Sesi tidak valid', text: 'Muat ulang halaman lalu coba lagi.', back: true });
}

function requireAdmin(req, res, next) {
  if (!req.session.adminId) return res.redirect('/admin/login');
  next();
}
const guard = [requireAdmin];
const guardPost = [requireAdmin, csrfCheck];

const notFound = res => res.status(404).render('message', { title: 'Tidak ditemukan', heading: 'Data tidak ditemukan', text: 'Data yang Anda cari tidak ada.', back: true });
const idOf = v => (/^\d{1,9}$/.test(String(v)) ? Number(v) : null);

/* ---------- Login ---------- */

router.get('/login', (req, res) => {
  if (req.session.adminId) return res.redirect('/admin');
  res.render('admin/login', { title: 'Masuk admin', error: null });
});

router.post('/login', csrfCheck, (req, res, next) => {
  const ip = req.ip;
  if (loginLimiter.count(ip) >= loginLimiter.max) {
    return res.status(429).render('admin/login', { title: 'Masuk admin', error: 'Terlalu banyak percobaan. Coba lagi dalam 15 menit.' });
  }
  const b = req.body || {};
  const a = db.prepare('SELECT * FROM admins WHERE email = ?').get(String(b.email || '').trim().toLowerCase());
  const ok = bcrypt.compareSync(String(b.password || '').slice(0, 200), a ? a.password_hash : DUMMY_HASH);
  if (!a || !ok) {
    loginLimiter.hit(ip);
    return res.status(401).render('admin/login', { title: 'Masuk admin', error: 'Email atau kata sandi salah.' });
  }
  loginLimiter.reset(ip);
  req.session.regenerate(err => {
    if (err) return next(err);
    req.session.adminId = a.id;
    req.session.csrf = crypto.randomBytes(16).toString('hex');
    res.redirect('/admin');
  });
});

router.post('/logout', guardPost, (req, res, next) => {
  req.session.destroy(err => (err ? next(err) : res.redirect('/admin/login')));
});

/* ---------- Dashboard ---------- */

router.get('/', guard, (req, res) => {
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const since = Date.now() - 30 * 24 * 3600 * 1000;
  const stats = {
    available: one("SELECT COUNT(*) n FROM listings WHERE status = 'available'").n,
    reserved: one("SELECT COUNT(*) n FROM listings WHERE status = 'reserved'").n,
    sold: one("SELECT COUNT(*) n FROM listings WHERE status = 'sold'").n,
    paidCount: one("SELECT COUNT(*) n FROM orders WHERE status = 'paid'").n,
    revenue: one("SELECT COALESCE(SUM(amount), 0) n FROM orders WHERE status = 'paid'").n,
    revenue30: one("SELECT COALESCE(SUM(amount), 0) n FROM orders WHERE status = 'paid' AND paid_at >= ?", since).n,
    toDeliver: one("SELECT COUNT(*) n FROM orders WHERE status = 'paid' AND delivered_at IS NULL").n,
  };
  const waiting = db.prepare(
    `SELECT o.id, o.code, o.amount, o.buyer_name, o.proof_at, l.title
     FROM orders o JOIN listings l ON l.id = o.listing_id WHERE o.status = 'verifying' ORDER BY o.proof_at`
  ).all();
  res.render('admin/dashboard', { title: 'Dasbor', stats, waiting });
});

/* ---------- Listing ---------- */

function parseListing(b) {
  const e = [];
  const d = {};
  d.platform = String(b.platform || '');
  if (!U.PLATFORMS[d.platform]) e.push('Pilih platform.');
  d.title = String(b.title || '').trim();
  if (d.title.length < 3 || d.title.length > 120) e.push('Judul 3 sampai 120 karakter.');
  d.price = Number(b.price);
  if (!Number.isInteger(d.price) || d.price < 1000 || d.price > 1e10) e.push('Harga harus bilangan bulat, minimal Rp1.000.');
  const fol = b.followers === '' || b.followers == null ? 0 : U.toInt(b.followers, 1e10);
  if (fol === null) e.push('Followers harus bilangan bulat tidak negatif.');
  d.followers = fol || 0;
  d.niche = String(b.niche || '').trim().slice(0, 60);
  const age = b.account_age_months === '' || b.account_age_months == null ? undefined : U.toInt(b.account_age_months, 1200);
  if (age === null) e.push('Umur akun (bulan) harus bilangan bulat tidak negatif.');
  d.account_age_months = age === undefined || age === null ? null : age;
  d.monetized = b.monetized ? 1 : 0;
  d.description = String(b.description || '').trim().slice(0, 4000);
  d.status = ['available', 'reserved', 'sold'].includes(b.status) ? b.status : 'available';
  return { d, e };
}

function activeOrder(listingId) {
  return db.prepare("SELECT id FROM orders WHERE listing_id = ? AND status IN ('pending','verifying')").get(listingId);
}

function saveImages(req, listingId) {
  const files = req.files || [];
  if (req.uploadError) req.flash('error', req.uploadError);
  let sort = db.prepare('SELECT COALESCE(MAX(sort), 0) n FROM listing_images WHERE listing_id = ?').get(listingId).n;
  let ok = 0;
  for (const f of files) {
    const name = U.saveImage(f.buffer, PUB_DIR);
    if (!name) { req.flash('error', `"${String(f.originalname).slice(0, 60)}" ditolak: bukan gambar JPG, PNG, atau WebP.`); continue; }
    db.prepare('INSERT INTO listing_images (listing_id, filename, sort) VALUES (?, ?, ?)').run(listingId, name, ++sort);
    ok++;
  }
  return ok;
}

router.get('/akun', guard, (req, res) => {
  const items = db.prepare(
    `SELECT l.*, (SELECT COUNT(*) FROM listing_images WHERE listing_id = l.id) AS img_count
     FROM listings l ORDER BY l.id DESC`
  ).all();
  res.render('admin/listings', { title: 'Akun', items });
});

router.get('/akun/baru', guard, (req, res) => {
  res.render('admin/listing_form', { title: 'Tambah akun', l: null, images: [], v: { status: 'available' }, errors: [], locked: false });
});

router.post('/akun', guardPost, handleUpload(upload.array('images', 8)), (req, res) => {
  const { d, e } = parseListing(req.body || {});
  if (e.length) return res.status(400).render('admin/listing_form', { title: 'Tambah akun', l: null, images: [], v: { ...(req.body || {}) }, errors: e, locked: false });
  const r = db.prepare(
    `INSERT INTO listings (platform, title, price, followers, niche, account_age_months, monetized, status, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(d.platform, d.title, d.price, d.followers, d.niche || null, d.account_age_months, d.monetized, d.status, d.description || null, Date.now());
  const id = Number(r.lastInsertRowid);
  saveImages(req, id);
  req.flash('ok', 'Akun ditambahkan.');
  res.redirect('/admin/akun/' + id + '/edit');
});

router.get('/akun/:id/edit', guard, (req, res) => {
  const id = idOf(req.params.id);
  const l = id && db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
  if (!l) return notFound(res);
  const images = db.prepare('SELECT * FROM listing_images WHERE listing_id = ? ORDER BY sort, id').all(id);
  res.render('admin/listing_form', { title: 'Ubah akun', l, images, v: l, errors: [], locked: !!activeOrder(id) });
});

router.post('/akun/:id', guardPost, handleUpload(upload.array('images', 8)), (req, res) => {
  const id = idOf(req.params.id);
  const l = id && db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
  if (!l) return notFound(res);
  const { d, e } = parseListing(req.body || {});
  const locked = !!activeOrder(id);
  if (e.length) {
    const images = db.prepare('SELECT * FROM listing_images WHERE listing_id = ? ORDER BY sort, id').all(id);
    return res.status(400).render('admin/listing_form', { title: 'Ubah akun', l, images, v: { ...(req.body || {}) }, errors: e, locked });
  }
  // Status dikunci selama ada order aktif agar akun tidak terjual ganda.
  let status = d.status;
  if (locked && status !== l.status) {
    status = l.status;
    req.flash('error', 'Status tidak diubah karena akun ini punya pesanan yang sedang berjalan. Selesaikan pesanannya dulu.');
  }
  db.prepare(
    `UPDATE listings SET platform = ?, title = ?, price = ?, followers = ?, niche = ?, account_age_months = ?,
       monetized = ?, status = ?, description = ? WHERE id = ?`
  ).run(d.platform, d.title, d.price, d.followers, d.niche || null, d.account_age_months, d.monetized, status, d.description || null, id);
  saveImages(req, id);
  req.flash('ok', 'Perubahan disimpan.');
  res.redirect('/admin/akun/' + id + '/edit');
});

router.post('/akun/:id/gambar/:imgId/hapus', guardPost, (req, res) => {
  const id = idOf(req.params.id);
  const imgId = idOf(req.params.imgId);
  const img = id && imgId && db.prepare('SELECT * FROM listing_images WHERE id = ? AND listing_id = ?').get(imgId, id);
  if (!img) return notFound(res);
  db.prepare('DELETE FROM listing_images WHERE id = ?').run(imgId);
  U.removeFile(PUB_DIR, img.filename);
  req.flash('ok', 'Gambar dihapus.');
  res.redirect('/admin/akun/' + id + '/edit');
});

router.post('/akun/:id/hapus', guardPost, (req, res) => {
  const id = idOf(req.params.id);
  const l = id && db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
  if (!l) return notFound(res);
  if (db.prepare('SELECT 1 FROM orders WHERE listing_id = ? LIMIT 1').get(id)) {
    req.flash('error', 'Akun ini sudah punya riwayat pesanan sehingga tidak bisa dihapus. Ubah statusnya menjadi Terjual.');
    return res.redirect('/admin/akun/' + id + '/edit');
  }
  const imgs = db.prepare('SELECT filename FROM listing_images WHERE listing_id = ?').all(id);
  db.prepare('DELETE FROM listings WHERE id = ?').run(id);
  imgs.forEach(i => U.removeFile(PUB_DIR, i.filename));
  req.flash('ok', 'Akun dihapus.');
  res.redirect('/admin/akun');
});

/* ---------- Pesanan ---------- */

router.get('/pesanan', guard, (req, res) => {
  const status = U.ORDER_STATUS[req.query.status] ? String(req.query.status) : '';
  const items = db.prepare(
    `SELECT o.*, l.title, l.platform FROM orders o JOIN listings l ON l.id = o.listing_id
     ${status ? 'WHERE o.status = ?' : ''} ORDER BY o.id DESC`
  ).all(...(status ? [status] : []));
  res.render('admin/orders', { title: 'Pesanan', items, status });
});

function loadOrderAdmin(id) {
  if (!id) return null;
  return db.prepare(
    `SELECT o.*, l.title, l.platform, l.status AS listing_status FROM orders o
     JOIN listings l ON l.id = o.listing_id WHERE o.id = ?`
  ).get(id);
}

router.get('/pesanan/:id', guard, (req, res) => {
  const o = loadOrderAdmin(idOf(req.params.id));
  if (!o) return notFound(res);
  res.render('admin/order', { title: 'Pesanan ' + o.code, o });
});

router.get('/bukti/:file', guard, (req, res) => {
  if (!/^[a-f0-9]{24}\.(jpg|png|webp)$/.test(req.params.file)) return notFound(res);
  res.sendFile(path.join(PROOF_DIR, req.params.file), err => { if (err && !res.headersSent) notFound(res); });
});

router.post('/pesanan/:id/konfirmasi', guardPost, (req, res) => {
  const id = idOf(req.params.id);
  const note = String((req.body || {}).note || '').trim().slice(0, 500);
  const result = tx(() => {
    const o = loadOrderAdmin(id);
    if (!o) return 'notfound';
    if (o.status === 'paid') return 'already';
    if (!['pending', 'verifying', 'expired'].includes(o.status)) return 'bad';
    if (o.status === 'expired') {
      // Pembayaran telat masuk: bisa dikonfirmasi hanya jika akun masih tersedia.
      if (o.listing_status !== 'available') return 'taken';
    }
    db.prepare("UPDATE orders SET status = 'paid', paid_at = ?, admin_note = ? WHERE id = ?").run(Date.now(), note || null, id);
    db.prepare("UPDATE listings SET status = 'sold' WHERE id = ?").run(o.listing_id);
    return 'ok';
  });
  const msg = {
    ok: ['ok', 'Pembayaran dikonfirmasi. Akun ditandai Terjual. Kirim akun ke pembeli lewat WhatsApp atau email.'],
    already: ['error', 'Pesanan ini sudah lunas.'],
    bad: ['error', 'Pesanan dengan status ini tidak bisa dikonfirmasi.'],
    taken: ['error', 'Pesanan kedaluwarsa dan akunnya sudah dipesan orang lain. Hubungi pembeli untuk pengembalian dana.'],
  }[result];
  if (result === 'notfound') return notFound(res);
  req.flash(msg[0], msg[1]);
  res.redirect('/admin/pesanan/' + id);
});

router.post('/pesanan/:id/tolak', guardPost, (req, res) => {
  const id = idOf(req.params.id);
  const note = String((req.body || {}).note || '').trim().slice(0, 500);
  const result = tx(() => {
    const o = loadOrderAdmin(id);
    if (!o) return 'notfound';
    if (!['pending', 'verifying'].includes(o.status)) return 'bad';
    db.prepare("UPDATE orders SET status = 'failed', admin_note = ? WHERE id = ?").run(note || null, id);
    db.prepare("UPDATE listings SET status = 'available' WHERE id = ? AND status = 'reserved'").run(o.listing_id);
    return 'ok';
  });
  if (result === 'notfound') return notFound(res);
  if (result === 'ok') req.flash('ok', 'Pesanan ditolak. Akun kembali Tersedia.');
  else req.flash('error', 'Hanya pesanan yang menunggu pembayaran atau konfirmasi yang bisa ditolak.');
  res.redirect('/admin/pesanan/' + id);
});

router.post('/pesanan/:id/dikirim', guardPost, (req, res) => {
  const id = idOf(req.params.id);
  const o = loadOrderAdmin(id);
  if (!o) return notFound(res);
  if (o.status !== 'paid') {
    req.flash('error', 'Hanya pesanan lunas yang bisa ditandai sudah dikirim.');
  } else {
    db.prepare('UPDATE orders SET delivered_at = COALESCE(delivered_at, ?) WHERE id = ?').run(Date.now(), id);
    req.flash('ok', 'Pesanan ditandai sudah dikirim.');
  }
  res.redirect('/admin/pesanan/' + id);
});

/* ---------- Pengaturan ---------- */

router.get('/pengaturan', guard, (req, res) => {
  res.render('admin/settings', { title: 'Pengaturan', errors: [] });
});

router.post('/pengaturan', guardPost, handleUpload(upload.single('qris')), (req, res) => {
  const b = req.body || {};
  const errors = [];
  const store = String(b.store_name || '').trim().slice(0, 60);
  if (store.length < 2) errors.push('Nama toko minimal 2 karakter.');
  const waRaw = String(b.wa_admin || '').trim();
  if (waRaw && !U.isWA(waRaw)) errors.push('Nomor WhatsApp tidak valid, contoh 081234567890.');
  if (req.uploadError) errors.push(req.uploadError);
  let qrisName = null;
  if (!errors.length && req.file) {
    qrisName = U.saveImage(req.file.buffer, PUB_DIR);
    if (!qrisName) errors.push('Gambar QRIS harus berupa JPG, PNG, atau WebP.');
  }
  if (errors.length) return res.status(400).render('admin/settings', { title: 'Pengaturan', errors });

  const cur = getSettings();
  setSetting('store_name', store);
  setSetting('wa_admin', waRaw ? U.normalizeWA(waRaw) : '');
  setSetting('bank_info', String(b.bank_info || '').trim().slice(0, 600));
  if (qrisName) {
    U.removeFile(PUB_DIR, cur.qris_image);
    setSetting('qris_image', qrisName);
  } else if (b.remove_qris) {
    U.removeFile(PUB_DIR, cur.qris_image);
    setSetting('qris_image', '');
  }
  req.flash('ok', 'Pengaturan disimpan.');
  res.redirect('/admin/pengaturan');
});

router.post('/pengaturan/sandi', guardPost, (req, res) => {
  const b = req.body || {};
  const a = db.prepare('SELECT * FROM admins WHERE id = ?').get(req.session.adminId);
  const fail = msg => { req.flash('error', msg); res.redirect('/admin/pengaturan'); };
  if (!a || !bcrypt.compareSync(String(b.current || '').slice(0, 200), a.password_hash)) return fail('Kata sandi saat ini salah.');
  const next = String(b.next || '');
  if (next.length < 10 || next.length > 200) return fail('Kata sandi baru minimal 10 karakter.');
  if (next !== String(b.confirm || '')) return fail('Konfirmasi kata sandi tidak sama.');
  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 12), a.id);
  req.flash('ok', 'Kata sandi diganti.');
  res.redirect('/admin/pengaturan');
});

module.exports = router;
