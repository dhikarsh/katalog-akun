const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'katalog-test-'));
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'kata-sandi-panjang-123';
process.env.SESSION_SECRET = 'x'.repeat(40);
process.env.RATE_CHECKOUT_MAX = '1000';

const { createApp, expireOrders } = require('../src/server');
const { db } = require('../src/db');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let server, base;
class Client {
  constructor() { this.cookie = ''; }
  async req(p, opts = {}) {
    const res = await fetch(base + p, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), cookie: this.cookie } });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (sc.length) this.cookie = sc.map(c => c.split(';')[0]).join('; ');
    return res;
  }
  form(p, data) {
    return this.req(p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data).toString() });
  }
  async csrf(p = '/admin/login') {
    const html = await (await this.req(p)).text();
    const m = html.match(/_csrf=([a-f0-9]+)/);
    assert.ok(m, 'csrf token tidak ditemukan di ' + p);
    return m[1];
  }
}
const admin = new Client();
let listingId;

test.before(async () => {
  const app = createApp();
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => server.close());

async function login(c) {
  const t = await c.csrf();
  const r = await c.form('/admin/login?_csrf=' + t, { email: 'admin@test.local', password: 'kata-sandi-panjang-123' });
  assert.equal(r.status, 302);
}

test('S-01: halaman admin tanpa login diarahkan ke login', async () => {
  const c = new Client();
  for (const p of ['/admin', '/admin/akun', '/admin/pesanan', '/admin/pengaturan']) {
    const r = await c.req(p);
    assert.equal(r.status, 302, p);
    assert.equal(r.headers.get('location'), '/admin/login');
  }
});

test('admin login berhasil dan POST tanpa csrf ditolak', async () => {
  await login(admin);
  const noToken = await admin.form('/admin/akun', { platform: 'tiktok', title: 'Tanpa token', price: '10000' });
  assert.equal(noToken.status, 403);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM listings WHERE title = 'Tanpa token'").get().n, 0);
  const bad = await admin.form('/admin/pengaturan/sandi?_csrf=salah', { current: 'x', next: 'y', confirm: 'y' });
  assert.equal(bad.status, 403);
});

test('admin menambah listing dengan gambar; upload non-gambar dan >5 MB ditolak', async () => {
  const t = await admin.csrf('/admin');
  const fd = new FormData();
  fd.append('platform', 'tiktok');
  fd.append('title', 'TikTok kuliner 50k');
  fd.append('price', '500000');
  fd.append('followers', '50000');
  fd.append('niche', 'Kuliner');
  fd.append('description', '<script>alert(1)</script> akun bagus');
  fd.append('status', 'available');
  fd.append('images', new Blob([PNG], { type: 'image/png' }), 'a.png');
  fd.append('images', new Blob(['MZ-bukan-gambar-sama-sekali'], { type: 'image/png' }), 'virus.png');
  const r = await admin.req('/admin/akun?_csrf=' + t, { method: 'POST', body: fd });
  assert.equal(r.status, 302);
  listingId = Number(r.headers.get('location').match(/akun\/(\d+)\/edit/)[1]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM listing_images WHERE listing_id = ?').get(listingId).n, 1);

  // >5 MB
  const big = new FormData();
  big.append('platform', 'tiktok'); big.append('title', 'Besar'); big.append('price', '10000');
  big.append('images', new Blob([Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024 + 10)])], { type: 'image/png' }), 'big.png');
  const rb = await admin.req('/admin/akun?_csrf=' + t, { method: 'POST', body: big });
  assert.equal(rb.status, 302);
  const newId = Number(rb.headers.get('location').match(/akun\/(\d+)\/edit/)[1]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM listing_images WHERE listing_id = ?').get(newId).n, 0);

  // tepat 5 MB diterima
  const edge = new FormData();
  edge.append('platform', 'tiktok'); edge.append('title', 'Pas 5MB'); edge.append('price', '10000');
  edge.append('images', new Blob([Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024 - PNG.length)])], { type: 'image/png' }), 'edge.png');
  const re = await admin.req('/admin/akun?_csrf=' + t, { method: 'POST', body: edge });
  const edgeId = Number(re.headers.get('location').match(/akun\/(\d+)\/edit/)[1]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM listing_images WHERE listing_id = ?').get(edgeId).n, 1);
});

test('S-07/F-01: katalog menampilkan listing, XSS ter-escape, filter bekerja', async () => {
  const c = new Client();
  const detail = await (await c.req('/akun/' + listingId)).text();
  assert.ok(!detail.includes('<script>alert(1)'), 'deskripsi harus ter-escape');
  assert.ok(detail.includes('&lt;script&gt;'));
  const all = await (await c.req('/')).text();
  assert.ok(all.includes('TikTok kuliner 50k'));
  const hit = await (await c.req('/?platform=tiktok&min=100000&max=600000')).text();
  assert.ok(hit.includes('TikTok kuliner 50k'));
  const miss = await (await c.req('/?platform=youtube')).text();
  assert.ok(!miss.includes('TikTok kuliner 50k'));
  const swapped = await c.req('/?min=900000&max=100000');
  assert.equal(swapped.status, 200);
  const sqli = await c.req("/?q=" + encodeURIComponent("' OR 1=1--"));
  assert.equal(sqli.status, 200);
  assert.ok(!(await sqli.text()).includes('TikTok kuliner 50k'));
});

test('M-03/M-02: dua checkout bersamaan, satu berhasil satu 409; nominal dari DB', async () => {
  const post = (name, extra = {}) => fetch(base + `/akun/${listingId}/beli`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ buyer_name: name, buyer_wa: '081234567890', amount: '1', ...extra }).toString(),
  });
  const [a, b] = await Promise.all([post('Budi'), post('Ani', { buyer_email: 'ani@mail.com' })]);
  const codes = [a.status, b.status].sort();
  assert.deepEqual(codes, [303, 409]);
  const orders = db.prepare("SELECT * FROM orders WHERE listing_id = ?").all(listingId);
  assert.equal(orders.length, 1);
  assert.ok(orders[0].amount >= 500001 && orders[0].amount <= 500999, 'amount = harga DB + kode unik, bukan 1');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = ?').get(listingId).status, 'reserved');
});

test('M-12: halaman pesanan tidak membocorkan kontak; kode tebakan 404', async () => {
  const o = db.prepare('SELECT * FROM orders WHERE listing_id = ?').get(listingId);
  const c = new Client();
  const html = await (await c.req('/pesanan/' + o.code)).text();
  assert.ok(html.includes(o.code));
  assert.ok(!html.includes('081234567890') && !html.includes('ani@mail.com') && !html.includes('Budi'));
  assert.equal((await c.req('/pesanan/1')).status, 404);
  assert.equal((await c.req('/pesanan/ORD-000000000000')).status, 404);
});

test('bukti bayar: non-gambar ditolak, gambar diterima, status jadi verifying', async () => {
  const o = db.prepare('SELECT * FROM orders WHERE listing_id = ?').get(listingId);
  const c = new Client();
  const bad = new FormData();
  bad.append('proof', new Blob(['<?php echo 1; ?>'], { type: 'image/png' }), 'x.php');
  await c.req(`/pesanan/${o.code}/bukti`, { method: 'POST', body: bad });
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(o.id).status, 'pending');

  const good = new FormData();
  good.append('proof', new Blob([PNG], { type: 'image/png' }), 'bukti.png');
  const r = await c.req(`/pesanan/${o.code}/bukti`, { method: 'POST', body: good });
  assert.equal(r.status, 303);
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id);
  assert.equal(row.status, 'verifying');
  assert.match(row.proof_file, /^[a-f0-9]{24}\.png$/);

  // bukti hanya bisa dilihat admin
  assert.equal((await new Client().req('/admin/bukti/' + row.proof_file)).status, 302);
  assert.equal((await admin.req('/admin/bukti/' + row.proof_file)).status, 200);
  assert.equal((await admin.req('/admin/bukti/..%2F..%2Fapp.db')).status, 404);
});

test('M-08: reservasi kedaluwarsa mengembalikan akun ke Tersedia', async () => {
  const o = db.prepare('SELECT * FROM orders WHERE listing_id = ?').get(listingId);
  db.prepare('UPDATE orders SET reserved_until = ? WHERE id = ?').run(Date.now() - 1000, o.id);
  assert.equal(expireOrders(), 1);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(o.id).status, 'expired');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = ?').get(listingId).status, 'available');
});

test('M-01/M-04: pesan ulang, admin konfirmasi lunas, akun Terjual tidak bisa di-checkout', async () => {
  const r = await fetch(base + `/akun/${listingId}/beli`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ buyer_name: 'Citra', buyer_email: 'citra@mail.com' }).toString(),
  });
  assert.equal(r.status, 303);
  const o = db.prepare("SELECT * FROM orders WHERE status = 'pending' AND listing_id = ?").get(listingId);
  const t = await admin.csrf('/admin');
  const ok = await admin.form(`/admin/pesanan/${o.id}/konfirmasi?_csrf=${t}`, { note: 'cocok' });
  assert.equal(ok.status, 302);
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id);
  assert.equal(row.status, 'paid');
  assert.ok(row.paid_at);
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = ?').get(listingId).status, 'sold');

  // konfirmasi ganda tidak mengubah paid_at
  await admin.form(`/admin/pesanan/${o.id}/konfirmasi?_csrf=${t}`, {});
  assert.equal(db.prepare('SELECT paid_at FROM orders WHERE id = ?').get(o.id).paid_at, row.paid_at);

  const again = await fetch(base + `/akun/${listingId}/beli`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ buyer_name: 'Dedi', buyer_wa: '081200000000' }).toString(),
  });
  assert.equal(again.status, 409);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM orders WHERE listing_id = ?").get(listingId).n, 2);
});

test('tolak pesanan mengembalikan akun ke Tersedia', async () => {
  const t = await admin.csrf('/admin');
  const fd = new FormData();
  fd.append('platform', 'youtube'); fd.append('title', 'YouTube uji tolak'); fd.append('price', '200000');
  const created = await admin.req('/admin/akun?_csrf=' + t, { method: 'POST', body: fd });
  const id = Number(created.headers.get('location').match(/akun\/(\d+)\/edit/)[1]);
  await fetch(base + `/akun/${id}/beli`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ buyer_name: 'Eka', buyer_wa: '081311112222' }).toString(),
  });
  const o = db.prepare("SELECT * FROM orders WHERE listing_id = ?").get(id);
  await admin.form(`/admin/pesanan/${o.id}/tolak?_csrf=${t}`, { note: 'nominal tidak sesuai' });
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(o.id).status, 'failed');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = ?').get(id).status, 'available');
});

test('S-08: kredensial tidak ada di skema maupun respons publik', async () => {
  const cols = db.prepare("SELECT name FROM pragma_table_info('listings')").all().map(c => c.name.toLowerCase());
  assert.ok(!cols.some(n => /password|credential|kredensial|login/.test(n)));
  const c = new Client();
  const html = await (await c.req('/akun/' + listingId)).text();
  assert.ok(!/password|kata sandi akun|kredensial:/i.test(html));
});

test('QRIS: admin unggah gambar QRIS, tampil di halaman pesanan', async () => {
  const t = await admin.csrf('/admin/pengaturan');
  const fd = new FormData();
  fd.append('store_name', 'Toko Uji'); fd.append('wa_admin', '081234567890'); fd.append('bank_info', 'BCA 123\na.n. Uji');
  fd.append('qris', new Blob([PNG], { type: 'image/png' }), 'qris.png');
  const r = await admin.req('/admin/pengaturan?_csrf=' + t, { method: 'POST', body: fd });
  assert.equal(r.status, 302);
  const s = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(x => [x.key, x.value]));
  assert.match(s.qris_image, /^[a-f0-9]{24}\.png$/);
  assert.equal(s.wa_admin, '6281234567890');

  const fd2 = new FormData();
  fd2.append('platform', 'instagram'); fd2.append('title', 'IG uji QRIS'); fd2.append('price', '300000');
  const created = await admin.req('/admin/akun?_csrf=' + t, { method: 'POST', body: fd2 });
  const id = Number(created.headers.get('location').match(/akun\/(\d+)\/edit/)[1]);
  const buy = await fetch(base + `/akun/${id}/beli`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ buyer_name: 'Fani', buyer_wa: '081355556666' }).toString(),
  });
  const page = await (await fetch(base + buy.headers.get('location'))).text();
  assert.ok(page.includes('/uploads/' + s.qris_image));
  assert.ok(page.includes('BCA 123'));
  const img = await fetch(base + '/uploads/' + s.qris_image);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
});

test('validasi form checkout', async () => {
  const id = db.prepare("SELECT id FROM listings WHERE status = 'available' LIMIT 1").get().id;
  const post = body => fetch(base + `/akun/${id}/beli`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString(),
  });
  assert.equal((await post({ buyer_name: '', buyer_wa: '0812' })).status, 400);
  assert.equal((await post({ buyer_name: 'Gina' })).status, 400);
  assert.equal((await post({ buyer_name: 'Gina', buyer_email: 'salah' })).status, 400);
  assert.equal((await post({ buyer_name: 'Gina', buyer_wa: '0812' })).status, 400);
});

test('S-02: brute force login dibatasi (dijalankan terakhir)', async () => {
  const c = new Client();
  const t = await c.csrf();
  const codes = [];
  for (let i = 0; i < 8; i++) {
    codes.push((await c.form('/admin/login?_csrf=' + t, { email: 'admin@test.local', password: 'salah-' + i })).status);
  }
  assert.deepEqual(codes.slice(0, 5), [401, 401, 401, 401, 401]);
  assert.ok(codes.slice(5).every(s => s === 429));
});
