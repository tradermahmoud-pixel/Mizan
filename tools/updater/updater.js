'use strict';
/* برنامج التحديث المنفصل لبرامج السيرفر المحلي (M1).
   أي commit جديد على GitHub بينزل على فولدر البرنامج، والبرنامج يتفتح من جديد، ولو النسخة الجديدة ماثبتتش بيرجع للي قبلها.

   ليه منفصل؟ البرامج مفتوحة على الإنترنت وشغالة بحساب LOCAL SERVICE اللي بيقرا الكود بس. البرنامج ده لوحده هو اللي بيكتب،
   وشغال كمهمة ويندوز بحساب SYSTEM. لو وقع أو اتمنع من الكتابة، البرامج مابتتأثرش.

   مكانه C:\MyApps\updater (مقفول على SYSTEM والمديرين، وفيه مفاتيح GitHub):
     apps\<id>.json   { id, title, dir, port, repo, branch, sub, token, sha, files, at, last, pending }
     backup\<id>\…    نسخ الملفات قبل كل تحديث     log.txt السجل
   بيكتب كمان: C:\MyApps\update-status\status.json (حالة من غير مفاتيح، كارت الإعدادات في ميزان بيعرضها)
               C:\MyApps\control\restart-<id>     (طلب إعادة تشغيل من supervisor.js)
   بيقرا:      C:\MyApps\control\check-update     (زرار «حدّث دلوقتي»)
   البرنامج ده مابيحدّثش نفسه: أي تعديل فيه بينزل بـ install.bat بس. */
const fs = require('fs'), path = require('path'), http = require('http'), https = require('https'), zlib = require('zlib'), crypto = require('crypto'), cp = require('child_process');

const VER = '1.0.0', WIN = process.platform === 'win32', E = process.env;
const HOME = __dirname, ROOT = path.dirname(HOME), APPS = path.join(HOME, 'apps'), CONTROL = path.join(ROOT, 'control'), CODE = path.join(ROOT, 'code'), STATUS = path.join(ROOT, 'update-status', 'status.json');
const GIT = E.UPD_GIT || 'https://github.com/', API = E.UPD_API || 'https://api.github.com/repos/', PUB = E.UPD_PUB || 'https://codeload.github.com/';
const EVERY = +E.UPD_POLL_MS || 60e3, UP_MS = +E.UPD_UP_MS || 150e3, STEADY = +E.UPD_STEADY_MS || 20e3, KEEP = 10, MAX_TAR = 300e6;

const sleep = ms => new Promise(r => setTimeout(r, ms));
/* ويندوز ساعات بيقفل الملف لحظة (أنتي فيروس/قراءة) */
function retry(f) { for (let i = 0; ; i++) try { return f(); } catch (e) { if (i >= 25 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } }
const writeAtomic = (f, b) => { fs.writeFileSync(f + '.tmp', b); retry(() => fs.renameSync(f + '.tmp', f)); };
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
function log(m) {
  console.log(m);
  try { const f = path.join(HOME, 'log.txt'); if (fs.existsSync(f) && fs.statSync(f).size > 5e5) { fs.rmSync(f + '.old', { force: true }); fs.renameSync(f, f + '.old'); } fs.appendFileSync(f, new Date().toLocaleString('sv-SE', { timeZone: 'Africa/Cairo' }) + '  ' + m + '\n'); } catch (e) {}
}

/* ---------- GitHub ---------- */
function get(url, auth, hops = 0) {
  return new Promise((res, rej) => {
    const rq = (url.startsWith('http:') ? http : https).get(url, { headers: { 'User-Agent': 'myapps-updater', 'Cache-Control': 'no-cache', ...(auth ? { Authorization: auth } : {}) } }, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && hops < 4) {
        r.resume(); const to = new URL(r.headers.location, url);
        return res(get(to.href, to.host === new URL(url).host ? auth : '', hops + 1)); // المفتاح مابيروحش لموقع تاني
      }
      if (r.statusCode !== 200) { r.resume(); return rej(Object.assign(new Error([401, 403, 404].includes(r.statusCode) ? `GitHub رفض الدخول (${r.statusCode}) — راجع مفتاح GitHub` : 'GitHub رد بـ ' + r.statusCode), { net: true, denied: [401, 403, 404].includes(r.statusCode) })); }
      const b = []; let n = 0; r.on('data', d => { n += d.length; if (n > MAX_TAR) rq.destroy(new Error('الملف المتحمّل أكبر من المتوقع')); else b.push(d); });
      r.on('end', () => (r.complete ? res(Buffer.concat(b)) : rej(Object.assign(new Error('التحميل اتقطع'), { net: true })))); r.on('error', rej);
    });
    rq.setTimeout(60e3, () => rq.destroy(new Error('GitHub مابيردش'))); rq.on('error', e => rej(Object.assign(e, { net: true })));
  });
}
async function remoteSha(c) {
  const t = (await get(GIT + c.repo + '/info/refs?service=git-upload-pack', c.token ? 'Basic ' + Buffer.from('x-access-token:' + c.token).toString('base64') : '')).toString('latin1');
  const m = t.split('\n').map(l => l.match(/([0-9a-f]{40}) refs\/heads\/(\S+)$/)).find(x => x && x[2] === c.branch);
  if (!m) throw Object.assign(new Error('مش لاقي فرع ' + c.branch + ' على GitHub'), { net: true });
  return m[1];
}
/* tar.gz → Map(المسار → Buffer). الملفات العادية بس، وأي مسار بيخرج برّه الفولدر بيترفض */
function untar(gz, sub) {
  const b = zlib.gunzipSync(gz, { maxOutputLength: MAX_TAR * 3 }), out = new Map(); let o = 0, long = null;
  const str = (s, n) => { const x = b.subarray(s, s + n); const z = x.indexOf(0); return x.subarray(0, z < 0 ? n : z).toString('utf8'); };
  while (o + 512 <= b.length && b[o]) {
    const size = parseInt(str(o + 124, 12).trim(), 8) || 0, type = String.fromCharCode(b[o + 156] || 48), pre = str(o + 345, 155);
    let name = long || (pre ? pre + '/' : '') + str(o, 100);
    const body = b.subarray(o + 512, o + 512 + size);
    if (body.length !== size) throw new Error('الملف المتحمّل ناقص');
    o += 512 + Math.ceil(size / 512) * 512;
    if (type === 'g') continue;
    if (type === 'x') { const m = body.toString('utf8').match(/(?:^|\n)\d+ path=([^\n]*)\n/); long = m ? m[1] : null; continue; }
    long = null;
    if (type !== '0') continue;
    name = name.split('/').slice(1).join('/');
    if (sub) { if (!name.startsWith(sub + '/')) continue; name = name.slice(sub.length + 1); }
    if (!name || name.split('/').some(p => !p || /^\.\.?$/.test(p) || /[. ]$/.test(p)) || /[\\:*?"<>|\x00-\x1f]/.test(name)) throw new Error('مسار غريب: ' + name);
    if (/(^|\/)node_modules\//i.test(name) || /(^|\/)\.env$/i.test(name)) continue; // ملفات الجهاز نفسه
    out.set(name, Buffer.from(body));
  }
  if (!out.has('package.json')) throw new Error('النسخة المتحمّلة ناقصة');
  return out;
}
async function fetchTree(c, sha) {
  const gz = await (c.token ? get(API + c.repo + '/tarball/' + sha, 'Bearer ' + c.token) : get(PUB + c.repo + '/tar.gz/' + sha));
  try { return untar(gz, c.sub); } catch (e) { if (e.code || /ناقص$/.test(e.message)) e.net = true; throw e; } // ملف متحمّل غلط: يتجرب تاني
}

/* ---------- الملفات (بصمة git، ومن غير فرق نهايات السطور بتاعة ويندوز) ---------- */
const blob = b => crypto.createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex');
const lf = b => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
const same = (b, ...shas) => shas.includes(blob(b)) || shas.includes(blob(lf(b)));
/* المسار لازم يكون جوه فولدر البرنامج ومن غير أي اختصار (junction/symlink) في السكة: البرنامج ده شغال بصلاحية النظام */
function target(dir, p) {
  let f = dir; const parts = p.split('/');
  for (let i = 0; i <= parts.length; i++) {
    try { if (fs.lstatSync(f).isSymbolicLink()) throw new Error('اختصار مش متوقع: ' + f); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; }
    if (i < parts.length) f = path.join(f, parts[i]);
  }
  return f;
}
const local = (dir, p) => { try { return fs.readFileSync(target(dir, p)); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; } };
function plan(dir, tree, files) {
  const put = [], del = [], conflict = [];
  for (const [p, buf] of tree) { const cur = local(dir, p); if (cur && same(cur, blob(buf))) continue; if (cur && !(files[p] && same(cur, files[p]))) conflict.push(p); else put.push(p); }
  for (const p of Object.keys(files)) if (!tree.has(p)) { const cur = local(dir, p); if (cur && same(cur, files[p])) del.push(p); }
  return { put, del, conflict };
}
const hashes = tree => Object.fromEntries([...tree].map(([p, b]) => [p, blob(b)]));
function writeFile(dir, p, buf) { const f = target(dir, p); fs.mkdirSync(path.dirname(f), { recursive: true }); retry(() => fs.writeFileSync(f + '.mznew', buf)); retry(() => fs.renameSync(f + '.mznew', f)); }
/* فحص إن ملفات السيرفر الجديدة مفيهاش غلط كتابة قبل ما نلمس أي حاجة */
function checkSyntax(tree, list) {
  const dir = path.join(HOME, 'stage'); fs.rmSync(dir, { recursive: true, force: true });
  try {
    if (tree.has('package.json')) { const pj = tree.get('package.json'); JSON.parse(pj.toString('utf8')); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'package.json'), pj); }
    for (const p of list.filter(p => /\.js$/.test(p) && !/(^|\/)(public|static|test|tests|vendor|tools)\//.test(p))) {
      const f = path.join(dir, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, tree.get(p));
      const r = cp.spawnSync(process.execPath, ['--check', f], { encoding: 'utf8', windowsHide: true, timeout: 60e3 });
      if (r.status !== 0) throw new Error('غلط في ' + p + ': ' + String(r.stderr || r.error || '').split('\n').filter(x => /Error/.test(x)).slice(0, 1).join(''));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/* المكتبات نفسها اتغيرت؟ (مش رقم نسخة البرنامج بس) */
function depsSig(read) {
  const J = p => { const b = read(p); try { return b ? JSON.parse(b.toString('utf8')) : {}; } catch (e) { return { bad: String(b) }; } }, p = J('package.json'), { '': _, ...packages } = J('package-lock.json').packages || {};
  return JSON.stringify([p.bad, p.dependencies || {}, p.optionalDependencies || {}, packages]);
}
function npmInstall(dir) {
  const d = path.dirname(process.execPath);
  const cli = [path.join(d, 'node_modules/npm/bin/npm-cli.js'), path.join(d, '../lib/node_modules/npm/bin/npm-cli.js')].find(f => fs.existsSync(f));
  if (!cli) throw new Error('npm مش موجود جنب node');
  const lock = local(dir, 'package-lock.json');
  // ignore-scripts: مفيش أي كود من المكتبات بيشتغل بصلاحية النظام
  const r = cp.spawnSync(process.execPath, [cli, 'install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 6e5, env: { ...E, npm_config_cache: path.join(HOME, 'npm-cache') } });
  if (lock) writeFile(dir, 'package-lock.json', lock); // npm ساعات بيعيد كتابته، ولازم يفضل زي GitHub
  if (r.status !== 0) throw new Error('npm install فشل: ' + String(r.stderr || r.error || '').trim().split('\n').slice(-2).join(' '));
}

/* ---------- حالة كل برنامج ---------- */
const appFile = id => path.join(APPS, id + '.json');
function load(id) {
  const a = readJson(appFile(id)); if (!a || !/^[a-z]+$/.test(id)) return null;
  const rel = path.relative(CODE, path.resolve(a.dir || '')); if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return { ...a, id, files: a.files || {} };
}
const save = a => writeAtomic(appFile(a.id), JSON.stringify(a));
const ids = () => fs.readdirSync(APPS).filter(f => /^[a-z]+\.json$/.test(f)).map(f => f.slice(0, -5)).sort();
const checked = new Set();
function share() {
  try { fs.mkdirSync(path.dirname(STATUS), { recursive: true }); writeAtomic(STATUS, JSON.stringify({ at: Date.now(), ver: VER, apps: ids().map(load).filter(Boolean).map(a => ({ id: a.id, title: a.title, sha: a.sha, at: a.at || 0, last: a.last || null, checked: checked.has(a.id) })) })); } catch (e) { log('الحالة ماتكتبتش: ' + e.message); }
}
function note(a, ok, sha, msg) { a.last = { at: Date.now(), ok, sha, msg }; try { save(a); } catch (e) { log(a.id + ': الحالة ماتحفظتش — ' + e.message); } log(a.id + ': ' + (ok ? '' : 'متوقف: ') + msg); share(); }

/* ---------- إعادة التشغيل عن طريق supervisor.js ---------- */
const health = port => new Promise(r => { const q = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: 5000 }, s => { s.resume(); s.on('end', () => r(s.statusCode === 200)); s.on('error', () => r(false)); }); q.on('timeout', () => q.destroy()); q.on('error', () => r(false)); });
const proc = id => { const s = readJson(path.join(CONTROL, 'status.json')), p = s && s.procs && s.procs[id]; return p && Date.now() - s.at < 30e3 ? { pid: +p.pid || 0, startedAt: +p.startedAt || 0 } : null; };
function killOld(a, pid) { // احتياطي لو الطلب ماتسلّمش: لازم نتأكد إن العملية دي بتاعة البرنامج فعلًا
  const mark = path.join(ROOT, 'run', a.id + '.env').toLowerCase();
  const cmd = WIN ? String(cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${+pid}").CommandLine`], { encoding: 'utf8', windowsHide: true, timeout: 60e3 }).stdout || '') : String(cp.spawnSync('ps', ['-o', 'args=', '-p', String(+pid)], { encoding: 'utf8' }).stdout || '');
  if (!cmd.toLowerCase().includes(mark)) return false;
  try { process.kill(+pid); return true; } catch (e) { return false; }
}
async function restart(a) {
  const was = proc(a.id), f = path.join(CONTROL, 'restart-' + a.id);
  try { fs.writeFileSync(f, '', { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  for (let i = 0; i < 30 && fs.existsSync(f); i++) await sleep(500);
  if (fs.existsSync(f)) { fs.rmSync(f, { force: true }); if (!(was && was.pid && killOld(a, was.pid))) throw new Error('مقدرتش أعيد تشغيل البرنامج'); }
  return was ? was.startedAt : 0;
}
/* اشتغل وفضل ثابت: بيرد على طول مدة STEADY من غير ما يتفتح من جديد */
async function steady(a, after) {
  let since = 0, run = 0;
  for (const t = Date.now(); Date.now() - t < UP_MS;) {
    const p = proc(a.id), fresh = !p || (p.pid && p.startedAt > after), ok = fresh && await health(a.port);
    if (!ok) since = 0; else if (!since || (p && p.startedAt !== run)) { since = Date.now(); run = p ? p.startedAt : 0; } // العدّاد بيبدأ من أول رد، حتى لو البرنامج اتأخر في الفتح
    if (since && Date.now() - since >= STEADY) return true;
    await sleep(1000);
  }
  return false;
}

/* ---------- التحديث والرجوع ---------- */
const backupDir = (a, l) => path.join(HOME, 'backup', a.id, l);
/* بيرجّع الملفات زي ما كانت قبل تحديث ماكملش (حتى لو الكهربا قطعت في النص) */
function undo(a) {
  const d = backupDir(a, a.pending.label), m = readJson(path.join(d, 'manifest.json'));
  if (!m) throw new Error('النسخة الاحتياطية مش موجودة: ' + d);
  for (const [p, had] of Object.entries(m.files)) { if (had) writeFile(a.dir, p, fs.readFileSync(path.join(d, 'files', p))); else retry(() => fs.rmSync(target(a.dir, p), { force: true })); }
  if (m.deps) npmInstall(a.dir);
}
function backup(a, pl, deps) {
  const l = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19) + '-before-' + pl.sha.slice(0, 7), d = backupDir(a, l), files = {};
  for (const p of [...pl.put, ...pl.del]) { const c = local(a.dir, p); files[p] = !!c; if (c) { const f = path.join(d, 'files', p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); } }
  fs.mkdirSync(d, { recursive: true }); writeAtomic(path.join(d, 'manifest.json'), JSON.stringify({ from: a.sha, to: pl.sha, deps, files }));
  try { const b = path.dirname(d); for (const x of fs.readdirSync(b).sort().slice(0, -KEEP)) fs.rmSync(path.join(b, x), { recursive: true, force: true }); } catch (e) {}
  return l;
}
async function deploy(a, sha) {
  const tree = await fetchTree(a, sha), pl = { sha, ...plan(a.dir, tree, a.files) };
  if (pl.conflict.length) return note(a, false, sha, 'ملفات متعدّلة على الجهاز نفسه ومش زي GitHub: ' + pl.conflict.slice(0, 8).join('، '));
  const n = pl.put.length + pl.del.length, done = () => { a.sha = sha; a.files = hashes(tree); a.at = Date.now(); delete a.pending; delete a.cut; };
  if (!n) { done(); return note(a, true, sha, `على نسخة ${sha.slice(0, 7)} (مفيش ملفات اتغيرت)`); }
  checkSyntax(tree, pl.put);
  const deps = depsSig(p => tree.get(p)) !== depsSig(p => local(a.dir, p));
  a.pending = { sha, label: backup(a, pl, deps) }; save(a); // قبل ما نلمس أي ملف
  let restarted = false;
  try {
    for (const p of pl.put) writeFile(a.dir, p, tree.get(p));
    for (const p of pl.del) retry(() => fs.rmSync(target(a.dir, p), { force: true }));
    if (deps) npmInstall(a.dir);
    const after = await restart(a); restarted = true;
    if (!await steady(a, after)) throw new Error('النسخة الجديدة ماثبتتش');
    done(); note(a, true, sha, `اتحدّث لـ ${sha.slice(0, 7)} (${n} ملف)`);
  } catch (e) { await back(a, e.message, restarted); }
}
async function back(a, why, restarted) {
  const sha = a.pending.sha; log(`${a.id}: رجوع للنسخة القديمة: ${why}`);
  undo(a); delete a.pending; save(a);
  let ok = true; if (restarted) { const after = await restart(a); ok = await steady(a, after); }
  note(a, false, sha, why + (ok ? ' — البرنامج راجع شغال على النسخة اللي قبلها' : ' — رجّعت النسخة القديمة بس البرنامج مابيردش، محتاج مراجعة'));
}

const lastNet = {};
async function tick(id, force) {
  const a = load(id); if (!a) return log(id + ': ملف الإعداد مش مظبوط');
  let sha = '';
  try {
    if (!proc(id)) throw Object.assign(new Error('supervisor.js مش شغال'), { net: true }); // لسه الجهاز بيفتح مثلًا
    if (a.pending) { // الجهاز اتقفل في نص تحديث: نرجّع القديم ونجرب تاني، وبعد 3 مرات نعتبر النسخة فاشلة
      a.cut = (a.cut || 0) + 1; save(a);
      if (a.cut >= 3) { a.cut = 0; await back(a, 'التحديث اتقطع في النص كذا مرة', true); } else { log(id + ': التحديث اللي فات اتقطع في النص — رجّعت الملفات وهجرب تاني'); undo(a); delete a.pending; save(a); }
    }
    sha = await remoteSha(a); delete lastNet[id];
    const tried = a.last && !a.last.ok && a.last.sha === sha; // نفس النسخة فشلت قبل كده: نستنى اللي بعدها أو «حدّث دلوقتي»
    if (a.sha !== sha && (force || !tried)) { log(`${id}: نسخة جديدة على GitHub: ${sha.slice(0, 7)}`); await deploy(a, sha); }
    else if (force || (a.sha === sha && a.last && !a.last.ok)) note(a, true, sha, 'على آخر نسخة');
  } catch (e) {
    const net = !sha || e.net;
    if (net && !force && !e.denied) { if (lastNet[id] !== e.message) log(`${id}: هيحاول تاني: ${e.message}`); lastNet[id] = e.message; }
    else if (!(a.last && !a.last.ok && a.last.msg === e.message && !force)) note(a, false, net ? '' : sha, e.message);
  }
  checked.add(id); share();
}

async function main() {
  if (WIN) await new Promise(r => { const s = require('net').createServer(); s.on('error', () => { console.log('already running'); process.exit(0); }); s.listen('\\\\.\\pipe\\myapps-updater', r); }); // نسخة واحدة بس
  for (const ev of ['uncaughtException', 'unhandledRejection']) process.on(ev, e => { log('مشكلة: ' + ((e && e.stack) || e)); process.exit(1); }); // المهمة بتشغّله تاني خلال دقيقة
  log('برنامج التحديث بدأ ' + VER + ' — ' + ids().join('، ')); share();
  const ask = path.join(CONTROL, 'check-update');
  for (let next = 0; ;) {
    let force = false; try { if (fs.existsSync(ask)) { fs.rmSync(ask, { force: true }); force = true; } } catch (e) { /* المرة الجاية */ }
    if (force || Date.now() >= next) { for (const id of ids()) await tick(id, force); next = Date.now() + EVERY; }
    await sleep(2000);
  }
}
module.exports = { VER, remoteSha, untar, plan, hashes, blob, same, target };
if (require.main === module) main();
