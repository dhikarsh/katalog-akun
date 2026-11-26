const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const { db, PUB_DIR, getSettings, expireOrders } = require('./db');
const { SqliteStore } = require('./session-store');
const U = require('./util');

function ensureAdmin() {
  const n = db.prepare('SELECT COUNT(*) AS n FROM admins').get().n;
  if (n > 0) return;
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pass = String(process.env.ADMIN_PASSWORD || '');
  if (!email || pass.length < 10) {
    console.warn('Belum ada admin. Isi ADMIN_EMAIL dan ADMIN_PASSWORD (min. 10 karakter) di .env, atau jalankan: npm run create-admin');
    return;
  }
  db.prepare('INSERT INTO admins (email, password_hash, created_at) VALUES (?, ?, ?)')
    .run(email, bcrypt.hashSync(pass, 12), Date.now());
  console.log('Admin pertama dibuat: ' + email);
}

function createApp() {
  const isSecure = process.env.COOKIE_SECURE === '1';
  const secret = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? null : crypto.randomBytes(32).toString('hex'));
  if (!secret) throw new Error('SESSION_SECRET wajib diisi di produksi');

  ensureAdmin();

  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'",
    });
    if (isSecure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.use('/uploads', express.static(PUB_DIR, { maxAge: '7d', index: false, dotfiles: 'deny' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '50kb' }));

  app.use(session({
    name: 'sid',
    secret,
    store: new SqliteStore(db),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: isSecure, maxAge: 8 * 60 * 60 * 1000 },
  }));

  app.use((req, res, next) => {
    req.flash = (type, msg) => { (req.session.flash = req.session.flash || []).push({ type, msg }); };
    res.locals.flash = req.session.flash || [];
    if (res.locals.flash.length) delete req.session.flash;
    res.locals.S = getSettings();
    res.locals.U = U;
    res.locals.rupiah = U.rupiah;
    res.locals.compact = U.compact;
    res.locals.fmtDate = U.fmtDate;
    res.locals.PLATFORMS = U.PLATFORMS;
    res.locals.LISTING_STATUS = U.LISTING_STATUS;
    res.locals.ORDER_STATUS = U.ORDER_STATUS;
    res.locals.waLink = (text) => {
      const wa = res.locals.S.wa_admin;
      return wa ? 'https://wa.me/' + wa + (text ? '?text=' + encodeURIComponent(text) : '') : '';
    };
    next();
  });

  app.use('/admin', require('./routes/admin'));
  app.use('/', require('./routes/public'));

  app.use((req, res) => {
    res.status(404).render('message', { title: 'Tidak ditemukan', heading: 'Halaman tidak ditemukan', text: 'Alamat yang Anda buka tidak ada atau sudah dihapus.', back: true });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error('error:', err && err.stack ? err.stack : err);
    if (res.headersSent) return;
    res.status(500).render('message', { title: 'Terjadi kesalahan', heading: 'Terjadi kesalahan', text: 'Permintaan gagal diproses. Coba lagi beberapa saat.', back: true });
  });

  return app;
}

if (require.main === module) {
  const app = createApp();
  const port = Number(process.env.PORT) || 3000;
  setInterval(() => { try { expireOrders(); } catch (e) { console.error('expire job', e.message); } }, 60 * 1000).unref();
  app.listen(port, () => console.log('Katalog berjalan di http://localhost:' + port));
}

module.exports = { createApp, expireOrders };
