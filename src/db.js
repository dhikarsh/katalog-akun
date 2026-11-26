const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const PUB_DIR = path.join(DATA_DIR, 'pub'); // gambar listing + QRIS (publik)
const PROOF_DIR = path.join(DATA_DIR, 'proofs'); // bukti bayar (hanya admin)
fs.mkdirSync(PUB_DIR, { recursive: true });
fs.mkdirSync(PROOF_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  title TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  followers INTEGER NOT NULL DEFAULT 0,
  niche TEXT,
  account_age_months INTEGER,
  monetized INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','sold')),
  description TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_listings_filter ON listings (status, platform, price);
CREATE TABLE IF NOT EXISTS listing_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  listing_id INTEGER NOT NULL REFERENCES listings(id),
  buyer_name TEXT NOT NULL,
  buyer_email TEXT,
  buyer_wa TEXT,
  amount INTEGER NOT NULL,
  unique_code INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','verifying','paid','expired','failed')),
  proof_file TEXT,
  proof_at INTEGER,
  admin_note TEXT,
  reserved_until INTEGER NOT NULL,
  paid_at INTEGER,
  delivered_at INTEGER,
  created_at INTEGER NOT NULL
);
-- satu akun hanya boleh punya satu order aktif
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active ON orders (listing_id) WHERE status IN ('pending','verifying');
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* sudah ter-rollback */ }
    throw e;
  }
}

const DEFAULTS = { store_name: 'Katalog Akun', qris_image: '', bank_info: '', wa_admin: '' };

function getSettings() {
  const out = { ...DEFAULTS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

// Order yang lewat batas reservasi menjadi kedaluwarsa dan akunnya kembali Tersedia.
function expireOrders(now = Date.now()) {
  return tx(() => {
    const rows = db.prepare(
      "SELECT id, listing_id FROM orders WHERE status IN ('pending','verifying') AND reserved_until < ?"
    ).all(now);
    for (const r of rows) {
      db.prepare("UPDATE orders SET status = 'expired' WHERE id = ?").run(r.id);
      db.prepare("UPDATE listings SET status = 'available' WHERE id = ? AND status = 'reserved'").run(r.listing_id);
    }
    return rows.length;
  });
}

module.exports = { db, tx, DATA_DIR, PUB_DIR, PROOF_DIR, getSettings, setSetting, expireOrders };
