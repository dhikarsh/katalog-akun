// Pakai: node scripts/create-admin.js email@contoh.com "kata-sandi-min-10"
// Jika email sudah ada, kata sandinya diganti.
const bcrypt = require('bcryptjs');
const { db } = require('../src/db');

const email = String(process.argv[2] || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const pass = String(process.argv[3] || process.env.ADMIN_PASSWORD || '');
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || pass.length < 10) {
  console.error('Pakai: node scripts/create-admin.js email@contoh.com "kata-sandi-min-10-karakter"');
  process.exit(1);
}
const hash = bcrypt.hashSync(pass, 12);
const ex = db.prepare('SELECT id FROM admins WHERE email = ?').get(email);
if (ex) {
  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hash, ex.id);
  console.log('Kata sandi admin diperbarui: ' + email);
} else {
  db.prepare('INSERT INTO admins (email, password_hash, created_at) VALUES (?, ?, ?)').run(email, hash, Date.now());
  console.log('Admin dibuat: ' + email);
}
