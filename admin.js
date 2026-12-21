'use strict';
/* بوابة صيانة عن بُعد محمية بمفتاح سري.
   - المفتاح في متغيّر البيئة MZ_ADMIN_KEY على السيرفر (M1)، مش في الكود ولا على GitHub.
   - البوابة مطفية تمامًا لو المفتاح مش متظبط أو أقصر من 16 حرف.
   - بتسمح لكلود يقرا/يعدّل قاعدة البيانات المحلية عن بُعد (لإصلاح الحسابات والبيانات).
   أي POST على /api لازم هيدر X-Mizan: 1 (حارس الـ CSRF العام)، وكمان هيدر x-mz-admin بالمفتاح. */
const crypto = require('crypto');

module.exports = function (app, { pool }) {
  const KEY = process.env.MZ_ADMIN_KEY || '';
  const ENABLED = KEY.length >= 16;

  function okKey(given) {
    if (!ENABLED || !given) return false;
    const a = crypto.createHash('sha256').update(String(given)).digest();
    const b = crypto.createHash('sha256').update(KEY).digest();
    return crypto.timingSafeEqual(a, b);
  }
  // 404 يخفي وجود المسار لو مفيش مفتاح أو المفتاح غلط
  function gate(req, res, next) {
    if (!ENABLED || !okKey(req.get('x-mz-admin'))) return res.status(404).json({ error: 'not found' });
    next();
  }

  // تأكيد إن البوابة والمفتاح شغّالين + معلومات سريعة عن القاعدة
  app.get('/api/admin/ping', gate, async (req, res) => {
    try {
      const r = await pool.query("select now() as t, current_database() as db, (select count(*)::int from docs) as docs");
      res.json({ ok: true, ...r.rows[0] });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // تنفيذ استعلام SQL (قراءة أو تعديل) على القاعدة المحلية
  app.post('/api/admin/sql', gate, async (req, res) => {
    const b = req.body || {};
    const sql = b.sql;
    const params = Array.isArray(b.params) ? b.params : [];
    if (typeof sql !== 'string' || !sql.trim()) return res.status(400).json({ ok: false, error: 'sql required' });
    const t0 = Date.now();
    try {
      const r = await pool.query(sql, params);
      console.log('[admin.sql]', sql.slice(0, 160).replace(/\s+/g, ' '), '=>', r.rowCount, 'rows', (Date.now() - t0) + 'ms');
      res.json({ ok: true, rowCount: r.rowCount, rows: r.rows });
    } catch (e) {
      console.error('[admin.sql] error:', e.message);
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  console.log('[admin] maintenance endpoint ' + (ENABLED ? 'ENABLED' : 'disabled (set MZ_ADMIN_KEY ≥16 chars)'));
};
