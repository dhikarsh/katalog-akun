document.addEventListener('DOMContentLoaded', function () {
  // Galeri: klik thumbnail mengganti gambar utama
  var main = document.getElementById('gal-main');
  document.querySelectorAll('[data-full]').forEach(function (b) {
    b.addEventListener('click', function () { if (main) main.src = b.dataset.full; });
  });

  // Hitung mundur sisa waktu bayar
  var cd = document.querySelector('[data-until]');
  if (cd) {
    var until = Number(cd.dataset.until);
    var tick = function () {
      var s = Math.max(0, Math.floor((until - Date.now()) / 1000));
      var m = Math.floor(s / 60), r = s % 60;
      cd.textContent = s === 0 ? 'waktu habis' : (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
    };
    tick();
    setInterval(tick, 1000);
  }

  // Muat ulang halaman pesanan saat status berubah
  var po = document.querySelector('[data-poll]');
  if (po) {
    var st = po.dataset.status;
    setInterval(function () {
      fetch(po.dataset.poll, { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (d) { if (d && d.status && d.status !== st) location.reload(); })
        .catch(function () {});
    }, 15000);
  }

  // Salin nominal
  document.querySelectorAll('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (navigator.clipboard) navigator.clipboard.writeText(b.dataset.copy).then(function () {
        b.classList.add('copied');
        setTimeout(function () { b.classList.remove('copied'); }, 1500);
      });
    });
  });

  // Konfirmasi sebelum tindakan yang tidak bisa dibatalkan
  document.querySelectorAll('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!confirm(f.dataset.confirm)) e.preventDefault(); });
  });
  document.querySelectorAll('button[data-confirm-btn]').forEach(function (b) {
    b.addEventListener('click', function (e) { if (!confirm(b.dataset.confirmBtn)) e.preventDefault(); });
  });
});
