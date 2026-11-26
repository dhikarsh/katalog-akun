const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const { db, tx, PROOF_DIR, expireOrders } = require('../db');
const U = require('../util');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: U.MAX_UPLOAD, files: 1 } });
const handleUpload = mw => (req, res, next) => mw(req, res, err => {
  if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'Ukuran file maksimal 5 MB.' : 'Upload gagal. Coba lagi.';
  next();
});

const checkoutLimiter = U.makeLimiter(Number(process.env.RATE_CHECKOUT_MAX) || 10, 10 * 60 * 1000);
const RESERVE_MS = (Number(process.env.RESERVE_MINUTES) || 30) * 60 * 1000;
const PROOF_HOLD_MS = (Number(process.env.PROOF_HOLD_HOURS) || 12) * 60 * 60 * 1000;
const USE_UNIQUE = process.env.UNIQUE_CODE !== '0';

const message = (res, status, heading, text) =>
  res.status(status).render('message', { title: heading, heading, text, back: true });

// Bersihkan reservasi yang sudah lewat waktu sebelum membaca data apa pun.
router.use((req, res, next) => {
  try { expireOrders(); } catch (e) { console.error('expire', e.message); }
  next();
});

const COVER = '(SELECT filename FROM listing_images WHERE listing_id = l.id ORDER BY sort, id LIMIT 1)';

router.get('/', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const platform = U.PLATFORMS[req.query.platform] ? String(req.query.platform) : '';
  let min = U.toInt(req.query.min);
  let max = U.toInt(req.query.max);
  if (min !== null && max !== null && min > max) [min, max] = [max, min];
  const sorts = {
    terbaru: 'l.id DESC',
    termurah: 'l.price ASC, l.id DESC',
    termahal: 'l.price DESC, l.id DESC',
    followers: 'l.followers DESC, l.id DESC',
  };
  const sort = sorts[req.query.sort] ? String(req.query.sort) : 'terbaru';

  const where = ["l.status IN ('available','reserved')"];
  const params = [];
  if (q) {
    const like = '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%';
    where.push("(l.title LIKE ? ESCAPE '\\' OR l.niche LIKE ? ESCAPE '\\' OR l.description LIKE ? ESCAPE '\\')");
    params.push(like, like, like);
  }
  if (platform) { where.push('l.platform = ?'); params.push(platform); }
  if (min !== null) { where.push('l.price >= ?'); params.push(min); }
  if (max !== null) { where.push('l.price <= ?'); params.push(max); }

  const items = db.prepare(
    `SELECT l.*, ${COVER} AS cover FROM listings l WHERE ${where.join(' AND ')} ORDER BY ${sorts[sort]}`
  ).all(...params);

  const counts = db.prepare("SELECT platform, COUNT(*) AS n FROM listings WHERE status = 'available' GROUP BY platform ORDER BY n DESC").all();
  const total = counts.reduce((a, c) => a + c.n, 0);
  const link = p => {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (p) sp.set('platform', p);
    if (min !== null) sp.set('min', min);
    if (max !== null) sp.set('max', max);
    if (sort !== 'terbaru') sp.set('sort', sort);
    const s = sp.toString();
    return '/' + (s ? '?' + s : '');
  };
  const tabs = [{ key: '', label: 'Semua', count: total, href: link(''), on: !platform }]
    .concat(counts.map(c => ({ key: c.platform, label: U.PLATFORMS[c.platform] || c.platform, count: c.n, href: link(c.platform), on: platform === c.platform })));

  res.render('home', { title: '', items, tabs, total, f: { q, platform, min, max, sort } });
});

router.get('/cek', (req, res) => {
  const code = String(req.query.kode || '').trim().toUpperCase();
  res.redirect('/pesanan/' + encodeURIComponent(code || 'x'));
});

function loadListing(id) {
  if (!/^\d{1,9}$/.test(String(id))) return null;
  const l = db.prepare('SELECT * FROM listings WHERE id = ?').get(Number(id));
  if (!l) return null;
  l.images = db.prepare('SELECT * FROM listing_images WHERE listing_id = ? ORDER BY sort, id').all(l.id);
  return l;
}

router.get('/akun/:id', (req, res) => {
  const l = loadListing(req.params.id);
  if (!l) return message(res, 404, 'Akun tidak ditemukan', 'Akun ini tidak ada atau sudah dihapus.');
  res.render('detail', { title: l.title, l, errors: [], v: {} });
});

router.post('/akun/:id/beli', (req, res) => {
  const l = loadListing(req.params.id);
  if (!l) return message(res, 404, 'Akun tidak ditemukan', 'Akun ini tidak ada atau sudah dihapus.');
  if (checkoutLimiter.hit(req.ip) > checkoutLimiter.max) {
    return message(res, 429, 'Terlalu banyak percobaan', 'Tunggu beberapa menit sebelum memesan lagi.');
  }

  const b = req.body || {};
  const v = {
    buyer_name: String(b.buyer_name || '').trim(),
    buyer_email: String(b.buyer_email || '').trim(),
    buyer_wa: String(b.buyer_wa || '').trim(),
  };
  const errors = [];
  if (v.buyer_name.length < 2 || v.buyer_name.length > 100) errors.push('Nama minimal 2 karakter.');
  if (!v.buyer_email && !v.buyer_wa) errors.push('Isi email atau nomor WhatsApp.');
  if (v.buyer_email && !U.isEmail(v.buyer_email)) errors.push('Format email tidak valid.');
  if (v.buyer_wa && !U.isWA(v.buyer_wa)) errors.push('Nomor WhatsApp tidak valid, contoh 081234567890.');
  if (errors.length) return res.status(400).render('detail', { title: l.title, l, errors, v });

  // Nominal selalu dari database. Input amount dari klien diabaikan.
  const code = tx(() => {
    const r = db.prepare("UPDATE listings SET status = 'reserved' WHERE id = ? AND status = 'available'").run(l.id);
    if (!r.changes) return null;
    const price = db.prepare('SELECT price FROM listings WHERE id = ?').get(l.id).price;
    const uc = USE_UNIQUE ? 1 + crypto.randomInt(999) : 0;
    const now = Date.now();
    const c = U.newOrderCode();
    db.prepare(
      `INSERT INTO orders (code, listing_id, buyer_name, buyer_email, buyer_wa, amount, unique_code, reserved_until, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(c, l.id, v.buyer_name, v.buyer_email || null, v.buyer_wa ? U.normalizeWA(v.buyer_wa) : null, price + uc, uc, now + RESERVE_MS, now);
    return c;
  });

  if (!code) {
    const fresh = loadListing(l.id);
    return res.status(409).render('detail', { title: l.title, l: fresh, errors: ['Akun ini sudah dipesan orang lain atau terjual.'], v });
  }
  res.redirect(303, '/pesanan/' + code);
});

const CODE_RE = /^ORD-[0-9A-F]{12}$/;
function loadOrder(code) {
  if (!CODE_RE.test(String(code))) return null;
  return db.prepare(
    `SELECT o.code, o.amount, o.unique_code, o.status, o.proof_file, o.admin_note, o.reserved_until, o.created_at,
            l.title AS listing_title, l.platform
     FROM orders o JOIN listings l ON l.id = o.listing_id WHERE o.code = ?`
  ).get(String(code));
}

router.get('/pesanan/:code/status', (req, res) => {
  const o = loadOrder(req.params.code);
  if (!o) return res.status(404).json({ error: 'not_found' });
  res.set('Cache-Control', 'no-store').json({ status: o.status });
});

router.get('/pesanan/:code', (req, res) => {
  const o = loadOrder(req.params.code);
  if (!o) return message(res, 404, 'Pesanan tidak ditemukan', 'Periksa kembali kode pesanan Anda.');
  res.set('Cache-Control', 'no-store');
  res.render('order', { title: 'Pesanan ' + o.code, o });
});

router.post('/pesanan/:code/bukti', (req, res, next) => {
  if (!loadOrder(req.params.code)) return message(res, 404, 'Pesanan tidak ditemukan', 'Periksa kembali kode pesanan Anda.');
  next();
}, handleUpload(upload.single('proof')), (req, res) => {
  const back = '/pesanan/' + req.params.code;
  const row = db.prepare('SELECT id, status, reserved_until, proof_file FROM orders WHERE code = ?').get(req.params.code);
  if (!['pending', 'verifying'].includes(row.status) || row.reserved_until < Date.now()) {
    req.flash('error', 'Pesanan ini sudah tidak bisa menerima bukti bayar.');
    return res.redirect(303, back);
  }
  if (req.uploadError) { req.flash('error', req.uploadError); return res.redirect(303, back); }
  if (!req.file) { req.flash('error', 'Pilih file bukti pembayaran terlebih dahulu.'); return res.redirect(303, back); }
  const name = U.saveImage(req.file.buffer, PROOF_DIR);
  if (!name) { req.flash('error', 'File harus berupa gambar JPG, PNG, atau WebP.'); return res.redirect(303, back); }

  const now = Date.now();
  const r = db.prepare(
    `UPDATE orders SET proof_file = ?, proof_at = ?, status = 'verifying', reserved_until = ?
     WHERE id = ? AND status IN ('pending','verifying')`
  ).run(name, now, now + PROOF_HOLD_MS, row.id);
  if (!r.changes) { U.removeFile(PROOF_DIR, name); req.flash('error', 'Pesanan ini sudah tidak bisa menerima bukti bayar.'); return res.redirect(303, back); }
  U.removeFile(PROOF_DIR, row.proof_file);
  req.flash('ok', 'Bukti pembayaran diterima. Admin akan memeriksa dan mengonfirmasi.');
  res.redirect(303, back);
});

module.exports = router;
