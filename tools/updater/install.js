'use strict';
/* تركيب برنامج التحديث المنفصل على السيرفر المحلي (M1) — مرة واحدة، من install.bat.
   بينقل إعدادات التحديث ومفاتيح GitHub من فولدرات البرامج لفولدر مقفول (C:\MyApps\updater)، ويعمل مهمة ويندوز بحساب SYSTEM،
   ويراقب البرامج بعدها. لو أي حاجة مش مظبوطة: بيوقف المهمة، والبرامج تفضل شغالة زي ما هي. التقرير في install-result.txt من غير أسرار. */
const fs = require('fs'), path = require('path'), http = require('http'), cp = require('child_process');
const U = require('./updater'), SYS = require(process.env.UPD_SYS || './win');
if (!process.argv.includes('--work')) { // الشغل في عملية منفصلة: كليك جوه الشباك الأسود بيوقّف اللي بيكتب عليه
  const F = path.join(__dirname, 'progress.txt'), o = fs.openSync(F, 'w'); let at = 0, done = null;
  const show = () => { const b = fs.readFileSync(F); if (b.length > at) { process.stdout.write(b.subarray(at)); at = b.length; } };
  const k = cp.spawn(process.execPath, [...process.execArgv, __filename, '--work'], { cwd: __dirname, detached: true, windowsHide: true, stdio: ['ignore', o, o] });
  k.on('exit', c => { done = c == null ? 1 : c; }); k.on('error', e => { console.log(e.message); done = 1; });
  setInterval(() => { show(); if (done != null) { try { fs.closeSync(o); fs.unlinkSync(F); } catch (e) {} process.exit(done); } }, 300);
} else {
const OUT = path.join(__dirname, 'install-result.txt'), lines = [], more = [], add = m => lines.push(m), say = m => console.log('  ' + m), sleep = ms => new Promise(r => setTimeout(r, ms));
const ROOT = process.env.UPD_ROOT || 'C:\\MyApps', HOME = path.join(ROOT, 'updater'), APPS = path.join(HOME, 'apps'), CONTROL = path.join(ROOT, 'control'), STATUS = path.join(ROOT, 'update-status', 'status.json');
const WATCH = +process.env.UPD_WATCH_MS || 75e3, MAX = +process.env.UPD_MAX_MS || 15 * 60e3;
const mask = s => String(s || '').replace(/([a-z][a-z0-9+]*:\/\/)[^\s"'`]*@/gi, '$1***@').replace(/((?:pass\w*|pwd|key|token|secret|pin|database_url)["']?\s*[=:]\s*["'`]?)[^\s"'`,;)]{4,}/gi, '$1***').replace(/eyJ[\w-]{10,}[\w.-]*|github_pat_\w+|gh[pousr]_\w+/g, '***');
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
const tail = (f, n) => { try { return fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).slice(-n).map(l => '   | ' + mask(l).slice(0, 220)); } catch (e) { return ['   (' + e.code + ')']; } };
const health = port => new Promise(r => { const q = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: 5000 }, s => { s.resume(); s.on('end', () => r(s.statusCode === 200)); s.on('error', () => r(false)); }); q.on('timeout', () => q.destroy()); q.on('error', () => r(false)); });
const KNOWN = readJson(path.join(__dirname, 'known.json')) || {};
const TITLE = { mizan: 'ميزان', pharmacy: 'الجزار — الصيدلية والتوصيل', hq: 'الكاشير — لوحة الإدارة', wallet: 'محفظتي الذكية' };
const finish = (c, head) => { fs.writeFileSync(OUT, '\uFEFF' + [head, '', ...lines, ...(more.length ? ['', '--- معلومات لـ Claude ---', ...more] : [])].join('\r\n') + '\r\n'); SYS.open(OUT); say('Finished - please send the Notepad page to Claude.'); process.exit(c); };
const stop = (...m) => { m.forEach(x => add(x)); finish(1, 'ماتركبش، والبرامج زي ما هي. ابعت الصفحة دي لـ Claude.'); };

(async () => {
  console.log('\n  Installing the separate updater (about 3-6 minutes). Please wait.\n');
  if (!SYS.admin()) return stop('محتاج صلاحية مدير: كليك يمين على install.bat ← Run as administrator ← Yes.');
  if (!fs.existsSync(path.join(ROOT, 'kit', 'supervisor.js'))) return stop('مالقيتش ' + ROOT + ' — اتأكد إنك على جهاز M1.');

  say('1/5 Checking the programs and GitHub access...');
  const st0 = readJson(path.join(CONTROL, 'status.json'));
  if (!st0 || !st0.procs || Date.now() - st0.at > 60e3) return stop('supervisor.js مش شغال أو مابيكتبش حالته (control\\status.json).');
  const apps = [], old = [];
  for (const id of Object.keys(TITLE)) {
    const envf = path.join(ROOT, 'run', id + '.env'); if (!fs.existsSync(envf)) { add(`■ ${TITLE[id]}: مش موجود على الجهاز`); continue; }
    const port = +((fs.readFileSync(envf, 'utf8').match(/^\s*(?:export\s+)?PORT\s*=\s*["']?(\d+)/m) || [])[1]) || 0;
    const found = []; // ملف الحالة بتاع التحديث القديم، شغال أو موقوف (.off)
    for (const d of [path.join(ROOT, 'code', id), path.join(ROOT, 'code', id, 'web')]) { let l = []; try { l = fs.readdirSync(d); } catch (e) {} for (const n of l) if (/^\.(mizan|auto)-deploy\.json(\.off(-\d+)?)?$/.test(n)) found.push({ d, f: path.join(d, n), at: fs.statSync(path.join(d, n)).mtimeMs, active: !/\.off/.test(n) }); }
    found.sort((a, b) => b.at - a.at); old.push(...found.map(x => ({ ...x, id })));
    const prev = readJson(path.join(APPS, id + '.json')), src = found[0] && readJson(found[0].f);
    const s = prev && prev.sha ? prev : src ? { ...src, dir: found[0].d } : null;
    if (!s || !s.sha || !s.files) { add(`■ ${TITLE[id]}: مالقيتش ملف حالة التحديث بتاعه — مش هيتحدّث تلقائي`); continue; }
    const a = { id, title: TITLE[id], dir: s.dir, port, repo: s.repo || (id === 'mizan' ? 'tradermahmoud-pixel/Mizan' : ''), branch: s.branch || 'main', sub: s.sub || '', token: s.token || '', sha: s.sha, files: s.files, at: s.at || 0, last: null, ...(prev && prev.pending ? { pending: prev.pending } : {}) };
    if (!a.repo || !port) { add(`■ ${TITLE[id]}: إعداداته ناقصة — مش هيتحدّث تلقائي`); continue; }
    // ملفات اتحطت على الجهاز بأداة إصلاح (known.json): نسخة معروفة من GitHub، مش تعديل يدوي
    for (const [p, shas] of Object.entries(KNOWN[id] || {})) try { const b = fs.readFileSync(path.join(a.dir, p)), k = shas.find(x => U.same(b, x)); if (k && a.files[p]) a.files[p] = k; } catch (e) {}
    a.up = await health(port);
    try { a.remote = await U.remoteSha(a); } catch (e) { add(`■ ${TITLE[id]}: مش قادر يوصل لـ GitHub — ${e.message}`); if (e.denied) continue; }
    more.push(`${id}: port ${port} ${a.up ? 'up' : 'DOWN'}  ${a.sha.slice(0, 7)} -> ${(a.remote || '?').slice(0, 7)}  ${a.repo}@${a.branch}${a.sub ? '/' + a.sub : ''}${a.token ? ' (private)' : ''}`);
    apps.push(a);
  }
  if (!apps.length) return stop('مفيش ولا برنامج جاهز للتحديث التلقائي.');
  const down = apps.filter(a => !a.up); if (down.length) return stop(...down.map(a => `■ ${a.title}: مابيردش دلوقتي. لازم يكون شغال قبل التركيب.`));

  say('2/5 Creating the protected folder...');
  SYS.stopTask();
  try {
    fs.mkdirSync(HOME, { recursive: true }); SYS.lock(HOME);
    const acl = SYS.acl(HOME); more.push('', acl); if (!SYS.locked(acl)) return stop('ماقدرتش أقفل فولدر التحديث على المديرين بس، فوقفت عشان مفاتيح GitHub.');
    fs.mkdirSync(APPS, { recursive: true }); fs.mkdirSync(path.dirname(STATUS), { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'updater.js'), path.join(HOME, 'updater.js'));
    for (const { up, remote, ...a } of apps) fs.writeFileSync(path.join(APPS, a.id + '.json'), JSON.stringify(a));
  } catch (e) { return stop('مشكلة في تجهيز الفولدر: ' + e.message); }
  // لو التحديث القديم لسه شغال جوه أي برنامج: نوقفه ونفتح البرنامج من غيره
  const act = old.filter(x => x.active && apps.some(a => a.id === x.id));
  for (const x of act) { const to = x.f + '.off-' + Date.now(); fs.renameSync(x.f, to); x.f = to; }
  for (const id of new Set(act.map(x => x.id))) try { fs.writeFileSync(path.join(CONTROL, 'restart-' + id), '', { flag: 'wx' }); } catch (e) {}
  if (act.length) await sleep(8000);

  say('3/5 Creating the Windows task...');
  const t0 = Date.now(); fs.rmSync(STATUS, { force: true });
  try { SYS.createTask(SYS.node(), path.join(HOME, 'updater.js'), HOME); SYS.runTask(); } catch (e) { SYS.removeTask(); return stop('ويندوز رفض المهمة: ' + e.message); }

  say('4/5 First update check (programs with a new version restart once)...');
  let s = null, told = new Set();
  const all = () => s && s.at >= t0 - 1000 && apps.every(a => (s.apps.find(x => x.id === a.id) || {}).checked);
  while (Date.now() - t0 < MAX && !all()) {
    await sleep(2000); s = readJson(STATUS); if (s) for (const x of s.apps) if (x.checked && !told.has(x.id)) { told.add(x.id); say('    checked: ' + x.id); }
    if (!s && Date.now() - t0 > 90e3) break;
  }
  const started = !!s && s.at >= t0 - 1000;

  say('5/5 Watching the programs...');
  for (const a of apps) { a.w = ''; } const t1 = Date.now();
  while (Date.now() - t1 < WATCH) { await Promise.all(apps.map(async a => { a.w += await health(a.port) ? '+' : 'x'; })); await sleep(2500); }
  let bad = 0; s = readJson(STATUS) || s;
  for (const a of apps) {
    const x = s && s.apps.find(y => y.id === a.id), ok = !/x/.test(a.w.slice(-12)); if (!ok) bad++;
    const v = x ? x.sha.slice(0, 7) : '؟', l = x && x.last;
    add(`■ ${a.title}: ${ok ? '✓ شغال' : '✕ مابيردش'} — نسخة ${v}${x && x.sha !== a.sha ? ' (كانت ' + a.sha.slice(0, 7) + ')' : ''}${l && !l.ok ? ' — ✕ ' + l.msg : ''}`); if (l && !l.ok) bad++;
    more.push(`${a.id}: ${a.w}`);
  }
  if (!started || !all()) { bad++; add('', started ? 'برنامج التحديث اشتغل بس ماخلّصش أول مراجعة.' : 'برنامج التحديث ماشتغلش.'); }
  more.push('', 'task: ' + SYS.taskState(), '', 'updater log:', ...tail(path.join(HOME, 'log.txt'), 30));
  if (!started) { SYS.removeTask(); return finish(1, 'برنامج التحديث ماشتغلش فشيلت المهمة، والبرامج شغالة زي ما هي. ابعت الصفحة دي لـ Claude.'); }
  // الإعدادات القديمة فيها مفاتيح GitHub وكانت مقروءة للبرامج: اتنقلت للفولدر المقفول، فبتتشال من مكانها
  for (const x of old) if (apps.some(a => a.id === x.id)) try { fs.rmSync(x.f, { force: true }); } catch (e) { more.push('old state: ' + e.message); }
  add('', bad ? 'برنامج التحديث شغال، بس فيه نقطة محتاجة مراجعة.' : 'أي تعديل على GitHub هينزل لوحده خلال دقيقة تقريبًا.');
  finish(bad ? 1 : 0, bad ? 'النتيجة: فيه حاجة محتاجة مراجعة. ابعت الصفحة دي لـ Claude.' : 'النتيجة: برنامج التحديث المنفصل شغال، والبرامج الأربعة ثابتة ✓');
})().catch(e => { try { SYS.removeTask(); } catch (x) {} add('حصلت مشكلة: ' + e.message); finish(1, 'ماتركبش، والبرامج زي ما هي. ابعت الصفحة دي لـ Claude.'); });
}
