const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PLATFORMS = {
  tiktok: 'TikTok',
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
  x: 'X (Twitter)',
  telegram: 'Telegram',
  lainnya: 'Lainnya',
};
const LISTING_STATUS = { available: 'Tersedia', reserved: 'Dipesan', sold: 'Terjual' };
const ORDER_STATUS = {
  pending: 'Menunggu pembayaran',
  verifying: 'Menunggu konfirmasi admin',
  paid: 'Lunas',
  expired: 'Kedaluwarsa',
  failed: 'Ditolak',
};
const MAX_UPLOAD = 5 * 1024 * 1024;

const rupiah = n => 'Rp' + Number(n).toLocaleString('id-ID');

const compact = n => {
  n = Number(n) || 0;
  const f = v => v.toLocaleString('id-ID', { maximumFractionDigits: 1 });
  if (n >= 1e6) return f(n / 1e6) + ' jt';
  if (n >= 1e3) return f(n / 1e3) + ' rb';
  return String(n);
};

const fmtDate = ms =>
  ms ? new Date(Number(ms)).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '-';

// Deteksi tipe gambar dari isi file (bukan dari nama atau header klien).
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

// Simpan gambar dengan nama acak. Mengembalikan nama file, atau null jika bukan gambar.
function saveImage(buf, dir) {
  const ext = sniffImage(buf);
  if (!ext) return null;
  const name = crypto.randomBytes(12).toString('hex') + '.' + ext;
  fs.writeFileSync(path.join(dir, name), buf, { flag: 'wx' });
  return name;
}

function removeFile(dir, name) {
  if (!name) return;
  try { fs.unlinkSync(path.join(dir, path.basename(String(name)))); } catch (_) { /* sudah tidak ada */ }
}

const isEmail = s => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s)) && String(s).length <= 120;
const isWA = s => /^(\+62|62|0)8\d{7,12}$/.test(String(s).replace(/[\s-]/g, ''));
const normalizeWA = s => {
  let d = String(s).replace(/[\s-]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('0')) d = '62' + d.slice(1);
  return d;
};

const newOrderCode = () => 'ORD-' + crypto.randomBytes(6).toString('hex').toUpperCase();

// Bilangan bulat tak negatif, atau null jika kosong/tidak valid.
function toInt(v, max = 1e11) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
}

function makeLimiter(max, windowMs) {
  const hits = new Map();
  const live = (k, now) => {
    const a = (hits.get(k) || []).filter(t => now - t < windowMs);
    if (a.length) hits.set(k, a); else hits.delete(k);
    return a;
  };
  return {
    max,
    count: k => live(k, Date.now()).length,
    hit: k => {
      const now = Date.now();
      const a = live(k, now);
      a.push(now);
      hits.set(k, a);
      return a.length;
    },
    reset: k => hits.delete(k),
  };
}

module.exports = {
  PLATFORMS, LISTING_STATUS, ORDER_STATUS, MAX_UPLOAD,
  rupiah, compact, fmtDate, sniffImage, saveImage, removeFile,
  isEmail, isWA, normalizeWA, newOrderCode, toInt, makeLimiter,
};
