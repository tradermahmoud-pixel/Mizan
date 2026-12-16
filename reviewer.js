'use strict';
/* ميزان — المراجع الآلي.
   عند كل حفظ لفاتورة بيع/شراء/مرتجع أو حركة خزينة، بيفحص العنصر المتغيّر بقواعد reviewrules،
   ولو لقى قيمة شاذة بيبعت تنبيه «خطأ» للمدير (في collection notifs، kind='review').
   التنبيهات الحيّة مقفولة افتراضيًا (الوضع الصامت): بتتسجّل للمراجعة بس لحد ما المدير يفعّلها
   من الإعدادات (settings.main.review.live = true). الحدود كلها من settings.main.review. */
const crypto = require('crypto');
const RULES = require('./public/reviewrules');

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const norm = s => String(s || '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[\sـ]+/g, '').toLowerCase();
const MATCH_NAMES = ['احمدعبدالرازق'];
const DAY = 864e5;

/* مين يستلم تنبيهات المراجعة + الحدود + حالة التفعيل */
async function cfg(db) {
  const [st, us, rl] = await Promise.all([
    db.query(`SELECT data FROM docs WHERE col='settings' AND id='main' AND NOT deleted`),
    db.query(`SELECT id, name, username, owner, disabled FROM users WHERE portal_party IS NULL`),
    db.query(`SELECT id, data FROM docs WHERE col='roles' AND NOT deleted`),
  ]);
  const s = (st.rows[0] && st.rows[0].data) || {};
  const rv = isObj(s.review) ? s.review : {};
  const roles = new Map(rl.rows.map(r => [r.id, (r.data && r.data.role) || '']));
  const users = us.rows.filter(u => !u.disabled);
  const to = Array.isArray(rv.users) && rv.users.length
    ? rv.users.filter(id => users.some(u => u.id === id))
    : users.filter(u => u.owner || ['full', 'manager'].includes(roles.get(u.id)) || MATCH_NAMES.some(m => norm(u.name).includes(m) || norm(u.username).includes(m))).map(u => u.id);
  const th = { from: RULES.startOf(rv) }; // بداية المراجعة ماشية مع الحدود لـ detect
  for (const k of Object.keys(RULES.DEF)) if (rv[k] != null && rv[k] !== '') th[k] = +rv[k];
  return { off: rv.off === true, live: rv.live === true, from: th.from, to, thresholds: th, users };
}

/* العناصر اللي اتغيّرت فعلًا بين base و next (جديدة أو محتواها اختلف) */
function changed(base, next) {
  const out = {}; base = isObj(base) ? base : {}; next = isObj(next) ? next : {};
  for (const [id, v] of Object.entries(next)) {
    if (!isObj(v)) continue;
    const b = base[id];
    if (!isObj(b) || JSON.stringify(b) !== JSON.stringify(v)) out[id] = v;
  }
  return out;
}

/* الـ pids المشار إليها في فواتير متغيّرة — عشان نجيب تكلفتها/سعر مستهلكها كمرجع */
function pidsOf(col, items) {
  if (col !== 'x_invoices') return [];
  const s = new Set();
  for (const v of Object.values(items)) if (isObj(v) && Array.isArray(v.lines)) for (const l of v.lines) if (l && l.pid) s.add(l.pid);
  return [...s];
}

async function loadProds(db, pids) {
  const m = new Map(); if (!pids.length) return m;
  const { rows } = await db.query(
    `SELECT e.k pid, e.v->>'name' name,
            NULLIF(e.v->>'cost','')::numeric cost,
            COALESCE(NULLIF(e.v->>'consumer','')::numeric, NULLIF(e.v->>'price','')::numeric) cons
     FROM docs d CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(d.data->'items')='object' THEN d.data->'items' ELSE '{}'::jsonb END) e(k,v)
     WHERE d.col='x_products' AND NOT d.deleted AND e.k = ANY($1)`, [pids]);
  for (const r of rows) m.set(r.pid, { name: r.name, cost: +r.cost || 0, cons: +r.cons || 0 });
  return m;
}

/* بيفحص تغيير ويرجّع الشواذ. prodMap اختياري (للانحرافات). thresholds.from = بداية المراجعة:
   المستند اللي قبلها ملاحظاته القديمة ملغية، ولو اتعدّل بننبّه على الغلط اللي التعديل نفسه جابه بس. */
function detect(col, base, next, prodMap, thresholds) {
  if (col !== 'x_invoices' && col !== 'x_cash') return [];
  const ctx = { cfg: thresholds || {}, prod: pid => (prodMap && prodMap.get(pid)) || null };
  const from = ctx.cfg.from;
  const sig = a => [a.code, a.pid || '', a.val].join('|');
  const out = [];
  for (const [id, v] of Object.entries(changed(base, next))) {
    const found = RULES.scanItems(col, { [id]: v }, ctx);
    if (!found.length) continue;
    if (RULES.dayOf(v, from)) { out.push(...found); continue; }
    const was = isObj(base) && isObj(base[id]) ? base[id] : null;
    if (!was) continue; // مستند قديم بيترحّل/بيترجّع
    const had = new Set(RULES.scanItems(col, { [id]: was }, ctx).map(sig));
    out.push(...found.filter(a => !had.has(sig(a))));
  }
  return out;
}

/* بيكتب تنبيهات المراجعة (تنبيه واحد لكل فاتورة/حركة فيها شذوذ). جوه نفس الـ transaction. */
async function emit(db, anomalies, actor, c) {
  if (!anomalies.length || !c || c.off || !c.live || !c.to.length) return 0;
  // تجميع حسب المستند
  const byRef = new Map();
  for (const a of anomalies) {
    const key = a.refType + ':' + a.refId;
    if (!byRef.has(key)) byRef.set(key, []);
    byRef.get(key).push(a);
  }
  const now = Date.now(); let n = 0;
  for (const [, list] of byRef) {
    const errs = list.filter(x => x.sev === 'err');
    const head = errs[0] || list[0];
    const to = c.to.filter(id => !actor || id !== actor.id);
    if (!to.length) continue;
    const d = {
      kind: 'review', at: now, to, seen: {}, src: 'mizan',
      by: actor ? actor.name : 'النظام', byId: actor ? actor.id : '',
      sev: errs.length ? 'err' : 'warn',
      what: head.invType === 'purchase' || head.invType === 'pret' ? 'فاتورة شراء' : head.refType === 'cash' ? 'حركة خزينة' : 'فاتورة بيع',
      no: head.no || '', party: head.party || '', date: head.date || '',
      msg: head.msg, count: list.length,
      items: list.slice(0, 8).map(x => ({ sev: x.sev, msg: x.msg })),
      ref: { c: head.refType, id: head.refId },
    };
    await db.query(`INSERT INTO docs(col,id,data,deleted,seq,updated_at,updated_by) VALUES('notifs',$1,$2,false,nextval('doc_seq'),$3,$4)`,
      ['n' + now.toString(36) + crypto.randomBytes(4).toString('hex'), JSON.stringify(d), now, actor ? actor.id : 'mizan']);
    n++;
  }
  return n;
}

function mount(app, { pool, auth }) {
  // حالة المراجع + مين يستلم (للعرض في الإعدادات)
  app.get('/api/review/config', auth(true), async (req, res, next) => {
    try {
      const c = await cfg(pool);
      const { rows: us } = await pool.query(`SELECT id, name FROM users WHERE portal_party IS NULL AND NOT disabled`);
      res.json({ off: c.off, live: c.live, from: c.from, thresholds: c.thresholds, defaults: RULES.DEF, to: c.to, users: us.map(u => ({ id: u.id, name: u.name })) });
    } catch (e) { next(e); }
  });
}

module.exports = { cfg, changed, pidsOf, loadProds, detect, emit, mount };
