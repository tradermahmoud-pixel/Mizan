'use strict';
/* ميزان — التحديث التلقائي على السيرفر المحلي (M1)، بديل Render:
   ⚠ من 17/12/2026 التحديث على M1 بيعمله برنامج منفصل (tools/updater)، لأن ميزان شغال بحساب مابيكتبش في فولدر الكود.
   الجزء اللي تحت بيشتغل بس لو فيه ملف حالة قديم جوه الفولدر. اللي شغال دلوقتي هو mount: حالة التحديث في الإعدادات.
   أي commit جديد على main ينزل لوحده، وميزان يعيد تشغيل نفسه، ولو النسخة الجديدة ماقامتش يرجع للي قبلها.

   بيشتغل بس لو فيه ملف .mizan-deploy.json جنب server.js (بيعمله برنامج التركيب tools/m1/install.js).
   طريقته: العملية الأصلية (اللي الويندوز/الخدمة مشغّلاها) بتفضل زي ما هي وتشغّل server.js كعملية فرعية وتبدّلها
   عند التحديث — فمش فارق ميزان شغال بإيه (خدمة، مهمة مجدولة، شباك أسود…)، ومتغيرات البيئة بتتورث زي ما هي.
   أي ملف متعدّل على الجهاز نفسه ومش زي GitHub: التحديث بيقف ومابيستبدلوش، والسبب بيظهر في الإعدادات.
   ملفات الجهاز (.env وغيره) اللي مش على GitHub مابتتلمسش. */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');
const cp = require('child_process');

const REPO = 'tradermahmoud-pixel/Mizan', BRANCH = 'main';
const GIT = process.env.MIZAN_GIT_URL || 'https://github.com/' + REPO + '.git';
const TAR = process.env.MIZAN_TAR_URL || 'https://codeload.github.com/' + REPO + '/tar.gz/';
const EVERY = +process.env.MIZAN_POLL_MS || 60e3;       // كل قد إيه يسأل GitHub
const UP_MS = +process.env.MIZAN_UP_MS || 120e3;        // أقصى وقت تقوم فيه النسخة الجديدة
const KEEP = 10;                                        // عدد النسخ القديمة المحفوظة

const sleep = ms => new Promise(r => setTimeout(r, ms));
const stateFile = root => path.join(root, '.mizan-deploy.json');
const workDir = root => path.join(root, '.mizan-deploy');
const readState = root => { try { return JSON.parse(fs.readFileSync(stateFile(root), 'utf8')); } catch (e) { return null; } };
function writeState(root, st) { const f = stateFile(root); fs.writeFileSync(f + '.tmp', JSON.stringify(st)); renameSafe(f + '.tmp', f); }
const enabled = root => !process.env.RENDER && fs.existsSync(stateFile(root));

/* ---------- GitHub ---------- */
function get(url, hops = 0) {
  return new Promise((res, rej) => {
    const rq = (url.startsWith('http:') ? http : https).get(url, { headers: { 'User-Agent': 'mizan-deploy', 'Cache-Control': 'no-cache' } }, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && hops < 4) { r.resume(); return res(get(new URL(r.headers.location, url).href, hops + 1)); }
      if (r.statusCode !== 200) { r.resume(); return rej(new Error('GitHub رد بـ ' + r.statusCode)); }
      const b = []; r.on('data', d => b.push(d)); r.on('end', () => (r.complete ? res(Buffer.concat(b)) : rej(new Error('التحميل اتقطع')))); r.on('error', rej);
    });
    rq.setTimeout(60e3, () => rq.destroy(new Error('GitHub مابيردش')));
    rq.on('error', rej);
  });
}
async function remoteSha() {
  const t = (await get(GIT + '/info/refs?service=git-upload-pack')).toString('latin1');
  const m = t.match(new RegExp('([0-9a-f]{40}) refs/heads/' + BRANCH + '\\n'));
  if (!m) throw new Error('مش لاقي فرع ' + BRANCH + ' على GitHub');
  return m[1];
}
/* tar.gz → Map(المسار → Buffer). الملفات العادية بس، وأي مسار بيخرج برّه الفولدر بيترفض */
function untar(gz) {
  const b = zlib.gunzipSync(gz), out = new Map(); let o = 0, long = null;
  const str = (s, n) => { const x = b.subarray(s, s + n); const z = x.indexOf(0); return x.subarray(0, z < 0 ? n : z).toString('utf8'); };
  while (o + 512 <= b.length && b[o]) {
    const size = parseInt(str(o + 124, 12).trim(), 8) || 0, type = String.fromCharCode(b[o + 156] || 48), pre = str(o + 345, 155);
    let name = long || (pre ? pre + '/' : '') + str(o, 100);
    const body = b.subarray(o + 512, o + 512 + size);
    if (body.length !== size) throw new Error('الملف المتحمّل ناقص');
    o += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') { const m = body.toString('utf8').match(/(?:^|\n)\d+ path=([^\n]*)\n/); long = m ? m[1] : null; continue; }
    long = null;
    if (type !== '0') continue;
    name = name.split('/').slice(1).join('/');
    if (!name || name.split('/').some(p => !p || p === '..' || p === '.') || /[\\:]/.test(name)) throw new Error('مسار غريب: ' + name);
    out.set(name, Buffer.from(body));
  }
  if (!out.has('server.js') || !out.has('package.json')) throw new Error('النسخة المتحمّلة ناقصة');
  return out;
}
const fetchTree = async sha => untar(await get(TAR + sha));

/* ---------- مقارنة الملفات (بصمة git، ومن غير فرق نهايات السطور بتاعة ويندوز) ---------- */
const blob = b => crypto.createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex');
const lf = b => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
const same = (b, ...shas) => shas.includes(blob(b)) || shas.includes(blob(lf(b)));
const local = (root, p) => { try { return fs.readFileSync(path.join(root, p)); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; } };
/* known(p) = البصمات المقبولة للنسخة الموجودة (يعني الملف ماتعدّلش على الجهاز) */
function plan(root, tree, known, prev) {
  const put = [], del = [], conflict = [];
  for (const [p, buf] of tree) {
    const cur = local(root, p);
    if (cur && same(cur, blob(buf))) continue;
    if (cur && !same(cur, ...known(p))) conflict.push(p); else put.push(p);
  }
  for (const p of Object.keys(prev || {})) if (!tree.has(p)) { const cur = local(root, p); if (cur && same(cur, prev[p])) del.push(p); }
  return { put, del, conflict };
}
/* ويندوز ساعات بيقفل الملف لحظة (أنتي فيروس/قراءة) */
function renameSafe(a, b) { for (let i = 0; ; i++) { try { return fs.renameSync(a, b); } catch (e) { if (i >= 25 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } }
function writeSafe(root, p, buf) { const f = path.join(root, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.mznew', buf); renameSafe(f + '.mznew', f); }
/* بيطبّق الخطة، ويرجّع دالة بترجّع كل حاجة زي ما كانت */
function apply(root, tree, pl, label) {
  const dir = path.join(workDir(root), 'backup', label), old = new Map();
  for (const p of [...pl.put, ...pl.del]) { const c = local(root, p); old.set(p, c); if (c) { const f = path.join(dir, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); } }
  const undo = () => { for (const [p, c] of old) { if (c) writeSafe(root, p, c); else try { fs.unlinkSync(path.join(root, p)); } catch (e) {} } };
  try { for (const p of pl.put) writeSafe(root, p, tree.get(p)); for (const p of pl.del) fs.unlinkSync(path.join(root, p)); }
  catch (e) { undo(); throw e; }
  try { const b = path.join(workDir(root), 'backup'); for (const d of fs.readdirSync(b).sort().slice(0, -KEEP)) fs.rmSync(path.join(b, d), { recursive: true, force: true }); } catch (e) {}
  return undo;
}
const hashes = tree => Object.fromEntries([...tree].map(([p, b]) => [p, blob(b)]));
const label = sha => new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19) + '-before-' + sha.slice(0, 7);
/* فحص إن ملفات السيرفر الجديدة مفيهاش غلط كتابة قبل ما نلمس أي حاجة */
function checkSyntax(root, tree, list) {
  const dir = path.join(workDir(root), 'stage'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  for (const p of list.filter(p => /^[^/]+\.js$/.test(p))) {
    const f = path.join(dir, p); fs.writeFileSync(f, tree.get(p));
    const r = cp.spawnSync(process.execPath, ['--check', f], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error('غلط في ' + p + ': ' + String(r.stderr || r.error || '').split('\n').filter(x => /Error/.test(x)).slice(0, 1).join(''));
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
function npmInstall(root) {
  const d = path.dirname(process.execPath);
  const cli = [path.join(d, 'node_modules/npm/bin/npm-cli.js'), path.join(d, '../lib/node_modules/npm/bin/npm-cli.js')].find(f => fs.existsSync(f));
  if (!cli) throw new Error('npm مش موجود جنب node');
  const lock = local(root, 'package-lock.json');
  const r = cp.spawnSync(process.execPath, [cli, 'install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 6e5 });
  if (lock) writeSafe(root, 'package-lock.json', lock); // npm ساعات بيعيد كتابته، ولازم يفضل زي GitHub
  if (r.status !== 0) throw new Error('npm install فشل: ' + String(r.stderr || r.error || '').trim().split('\n').slice(-2).join(' '));
}

/* ---------- العملية الأصلية ---------- */
function supervise(entry) {
  const root = path.dirname(entry);
  let kid = null, swapping = false, busy = false;
  const log = m => {
    const l = new Date().toLocaleString('sv-SE', { timeZone: 'Africa/Cairo' }) + '  ' + m; console.log('[تحديث]', m);
    try { const f = path.join(workDir(root), 'log.txt'); fs.mkdirSync(workDir(root), { recursive: true }); if (fs.existsSync(f) && fs.statSync(f).size > 5e5) fs.renameSync(f, f + '.old'); fs.appendFileSync(f, l + '\n'); } catch (e) {}
  };
  const start = () => {
    const st = readState(root) || {};
    const k = cp.fork(entry, process.argv.slice(2), { cwd: process.cwd(), windowsHide: true, env: { ...process.env, MIZAN_CHILD: '1', MIZAN_COMMIT: st.sha || '' } });
    kid = k; k.up = false;
    k.on('message', m => { if (m === 'up') k.up = true; else if (m === 'check') tick(true); });
    k.on('error', e => log('مشكلة في تشغيل ميزان: ' + e.message));
    // لو ميزان وقع لوحده: نخرج بنفس الكود زي ما كان بيحصل من غير التحديث التلقائي
    k.on('exit', c => { k.gone = true; if (k === kid && !swapping) process.exit(c == null ? 1 : c); });
    return k;
  };
  const stop = async k => {
    if (!k || k.gone) return;
    try { k.send('stop'); } catch (e) {}
    for (let i = 0; i < 60 && !k.gone; i++) await sleep(100);
    if (!k.gone) { k.kill('SIGKILL'); for (let i = 0; i < 50 && !k.gone; i++) await sleep(100); }
  };
  const healthy = async k => {
    for (const t = Date.now(); Date.now() - t < UP_MS && !k.gone;) { if (k.up) { await sleep(3000); return !k.gone; } await sleep(200); }
    return false;
  };
  const note = (ok, sha, msg) => { const st = readState(root) || {}; st.last = { at: Date.now(), ok, sha, msg }; try { writeState(root, st); } catch (e) { log('الحالة ماتكتبتش: ' + e.message); } log((ok ? '' : 'متوقف: ') + msg); };

  async function deploy(sha) {
    const st = readState(root); const tree = await fetchTree(sha);
    const pl = plan(root, tree, p => [st.files[p]], st.files);
    if (pl.conflict.length) return note(false, sha, 'ملفات متعدّلة على الجهاز نفسه ومش زي GitHub: ' + pl.conflict.join('، '));
    checkSyntax(root, tree, pl.put);
    const deps = pl.put.some(p => p === 'package.json' || p === 'package-lock.json');
    let undo = () => {}, restarted = false;
    swapping = true;
    try {
      undo = apply(root, tree, pl, label(sha));
      if (deps) npmInstall(root);
      writeState(root, { ...st, sha, files: hashes(tree), at: Date.now() });
      restarted = true; await stop(kid);
      if (!await healthy(start())) throw new Error('النسخة الجديدة ماقامتش');
      note(true, sha, `اتحدّث لـ ${sha.slice(0, 7)} (${pl.put.length + pl.del.length} ملف)`);
    } catch (e) {
      log('رجوع للنسخة القديمة: ' + e.message);
      if (restarted) await stop(kid);
      undo(); writeState(root, st);
      if (deps) try { npmInstall(root); } catch (e2) { log(e2.message); }
      if (restarted) start();
      note(false, sha, e.message + ' — ميزان راجع شغال على النسخة اللي قبلها');
    } finally { swapping = false; if (kid.gone) process.exit(1); }
  }
  async function tick(force) {
    if (busy) return; busy = true; let sha = '';
    try {
      sha = await remoteSha(); const st = readState(root);
      const tried = st.last && !st.last.ok && st.last.sha === sha;   // نفس النسخة فشلت قبل كده: نستنى اللي بعدها أو «حدّث دلوقتي»
      if (st.sha !== sha && (force || !tried)) { log('نسخة جديدة على GitHub: ' + sha.slice(0, 7)); await deploy(sha); }
      else if (force) note(true, sha, 'ميزان على آخر نسخة');
    } catch (e) {
      const net = !sha || /GitHub|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|اتقطع|ناقص/.test(e.message + (e.code || ''));
      if (net && !force) log('هيحاول تاني: ' + e.message); else note(false, net ? '' : sha, e.message);
    } finally { busy = false; }
  }
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { swapping = true; await stop(kid); process.exit(0); });
  start(); setTimeout(tick, Math.min(EVERY, 15e3)); setInterval(tick, EVERY);
}

/* ---------- جوه ميزان نفسه (العملية الفرعية) ---------- */
function attach(server) {
  if (!process.env.MIZAN_CHILD || !process.send) return;
  process.on('disconnect', () => process.exit(0)); // العملية الأصلية اتقفلت
  process.on('message', m => { if (m !== 'stop') return; server.close(() => process.exit(0)); if (server.closeIdleConnections) server.closeIdleConnections(); setTimeout(() => process.exit(0), 4000).unref(); });
  process.send('up');
}
function mount(app, { auth }) {
  // باقي البرامج على نفس الجهاز: كل واحد بيكتب حالته هنا (tools/others/autodeploy.js)
  const others = () => { try { const d = path.join(process.env.ProgramData || require('os').tmpdir(), 'auto-deploy'); return fs.readdirSync(d).filter(f => /^[\w-]+\.json$/.test(f)).map(f => { try { const o = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return { title: String(o.title || o.id), sha: String(o.sha || ''), at: +o.at || 0, last: o.last || null }; } catch (e) { return null; } }).filter(Boolean); } catch (e) { return []; } };
  /* برنامج التحديث المنفصل (tools/updater): هو اللي بينزّل التعديلات، وميزان بيعرض حالته بس */
  const SEP = process.env.MIZAN_UPDATE_STATUS || path.join(__dirname, '..', '..', 'update-status', 'status.json'), ASK = process.env.MIZAN_UPDATE_ASK || path.join(__dirname, '..', '..', 'control', 'check-update');
  const sep = () => { try { const s = JSON.parse(fs.readFileSync(SEP, 'utf8')); return s && Array.isArray(s.apps) ? s : null; } catch (e) { return null; } };
  const view = () => {
    const s = sep();
    if (s) { const me = s.apps.find(a => a.id === 'mizan') || {}; return { on: true, stopped: Date.now() - s.at > 10 * 60e3, seen: s.at, sha: me.sha || '', at: me.at || 0, last: me.last || null, others: s.apps.filter(a => a.id !== 'mizan') }; }
    const st = readState(__dirname); return { others: others(), on: !!(process.env.MIZAN_CHILD && st), sha: (st && st.sha) || '', at: (st && st.at) || 0, last: (st && st.last) || null };
  };
  app.get('/api/deploy', auth(true), (req, res) => res.json(view()));
  app.post('/api/deploy/check', auth(true), (req, res) => { if (sep()) try { fs.writeFileSync(ASK, ''); } catch (e) { console.error('check-update', e.message); } else if (process.env.MIZAN_CHILD && process.send) process.send('check'); res.json(view()); });
}

module.exports = { enabled, supervise, attach, mount, remoteSha, fetchTree, plan, apply, hashes, label, checkSyntax, npmInstall, readState, writeState, local, same, blob, workDir, stateFile };
