const session = require('express-session');

// Penyimpan sesi di SQLite agar sesi admin tidak hilang saat server restart.
class SqliteStore extends session.Store {
  constructor(db) {
    super();
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL)');
    this.timer = setInterval(() => {
      try { db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()); } catch (_) { /* abaikan */ }
    }, 10 * 60 * 1000);
    this.timer.unref();
  }

  get(sid, cb) {
    try {
      const r = this.db.prepare('SELECT data, expires FROM sessions WHERE sid = ?').get(sid);
      if (!r || r.expires < Date.now()) return cb(null, null);
      cb(null, JSON.parse(r.data));
    } catch (e) { cb(e); }
  }

  set(sid, sess, cb) {
    try {
      const exp = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 86400000;
      this.db.prepare('INSERT OR REPLACE INTO sessions (sid, data, expires) VALUES (?, ?, ?)')
        .run(sid, JSON.stringify(sess), exp);
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }

  destroy(sid, cb) {
    try {
      this.db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
}

module.exports = { SqliteStore };
