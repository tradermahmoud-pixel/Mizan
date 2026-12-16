'use strict';
/* إعادة تشغيل برامج السيرفر المحلي كلها مرة واحدة عشان التحديث التلقائي يشتغل.
   البرامج شغالة تحت C:\MyApps\kit\supervisor.js من مهمة مجدولة بحساب SYSTEM. بنوقف المهمة، نقفل أي نسخة فضلت شغالة، نشغّل المهمة تاني،
   ونستنى كل برنامج يرد ويبقى تحت التحديث التلقائي. لو المهمة مش متحددة بالظبط: مابنلمسش حاجة. التفاصيل (من غير أسرار) في restart-result.txt */
const fs = require('fs'), path = require('path'), http = require('http'), cp = require('child_process');
/* الشغل كله في عملية منفصلة من غير شاشة: كليك جوه الشباك الأسود بيوقّف أي برنامج بيكتب عليه، وماينفعش ده يحصل والبرامج مقفولة */
if (!process.argv.includes('--work')) {
  const F = path.join(__dirname, 'progress.txt'), o = fs.openSync(F, 'w'); let at = 0, done = null;
  const show = () => { const b = fs.readFileSync(F); if (b.length > at) { process.stdout.write(b.subarray(at)); at = b.length; } };
  const k = cp.spawn(process.execPath, [...process.execArgv, __filename, '--work'], { cwd: __dirname, detached: true, windowsHide: true, stdio: ['ignore', o, o] });
  k.on('exit', c => { done = c == null ? 1 : c; }); k.on('error', e => { console.log(e.message); done = 1; });
  setInterval(() => { show(); if (done != null) { try { fs.closeSync(o); fs.unlinkSync(F); } catch (e) {} process.exit(done); } }, 300);
} else {
const WIN = process.platform === 'win32', OUT = path.join(__dirname, 'restart-result.txt'), lines = [], more = [], add = m => lines.push(m), say = m => console.log('  ' + m);
const BACK = +process.env.RESTART_WAIT_MS || 150e3, sleep = ms => new Promise(r => setTimeout(r, ms));
const mask = s => String(s || '').replace(/([a-z][a-z0-9+]*:\/\/)[^\s"'`]*@/gi, '$1***@').replace(/((?:pass\w*|pwd|key|token|secret|pin|database_url)["']?\s*[=:]\s*["'`]?)[^\s"'`,;)]{4,}/gi, '$1***').replace(/eyJ[\w-]{10,}[\w.-]*|github_pat_\w+|gh[pousr]_\w+/g, '***');
const run = (f, a) => { try { return cp.execFileSync(f, a, { encoding: 'utf8', windowsHide: true, timeout: 90e3, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return ''; } };
const psh = s => { const t = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from('$ProgressPreference="SilentlyContinue";[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + s, 'utf16le').toString('base64')]); try { const j = JSON.parse(t.replace(/^\uFEFF/, '')); return Array.isArray(j) ? j : [j]; } catch (e) { return []; } };
const procs = () => WIN
  ? psh('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress').map(p => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name || '', cmd: p.CommandLine || '' }))
  : run('ps', ['-eo', 'pid=,ppid=,args=']).split('\n').map(l => l.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map(m => ({ pid: +m[1], ppid: +m[2], name: m[3].split(' ')[0].split('/').pop(), cmd: m[3] }));
const health = port => new Promise(r => { const q = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: 5000 }, s => { s.resume(); s.on('end', () => r({ ok: s.statusCode === 200, ver: s.headers['x-app-version'] || s.headers['x-mizan-build'] || '' })); }); q.on('timeout', () => q.destroy()); q.on('error', () => r(null)); });
const isNode = p => /^node(\.exe)?$/i.test(p.name), isSup = p => isNode(p) && /[\\/]supervisor\.js/.test(p.cmd);
function kill(pid) { // process.kill بيترفض لعمليات SYSTEM، وtaskkill /F بيقدر
  try { process.kill(pid); return true; } catch (e) { if (e.code === 'ESRCH') return true; }
  return cp.spawnSync('taskkill', ['/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore', timeout: 60e3 }).status === 0;
}
const TITLE = { mizan: 'ميزان', pharmacy: 'الجزار — الصيدلية والتوصيل', hq: 'الكاشير — لوحة الإدارة', wallet: 'محفظتي الذكية' };
let ROOT = '';
const tail = (f, n) => { try { const s = fs.statSync(f), k = Math.min(s.size, 20000), b = Buffer.alloc(k), h = fs.openSync(f, 'r'); fs.readSync(h, b, 0, k, s.size - k); fs.closeSync(h); return b.toString('utf8').trim().split(/\r?\n/).slice(-n).map(l => '   | ' + mask(l).slice(0, 220)); } catch (e) { return ['   | (' + e.code + ')']; } };
function details() {
  more.push('', '--- معلومات لـ Claude ---'); procs().filter(p => p.pid !== process.pid && (isNode(p) || /^cloudflared/i.test(p.name))).forEach(p => more.push(`${p.pid} ← ${p.ppid}  ${mask(p.cmd).slice(0, 170)}`));
  if (!ROOT) return;
  const logs = []; (function walk(d, n) { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) {} for (const e of es) { const f = path.join(d, e.name); if (e.isDirectory()) { if (n < 3 && !/^(node_modules|run|data|\.git|public|.*backup.*)$/i.test(e.name)) walk(f, n + 1); } else if (/\.(log|out|err)$|^log\.txt$/i.test(e.name)) { const s = fs.statSync(f); if (Date.now() - s.mtimeMs < 864e5 && s.size) logs.push([f, s.mtimeMs]); } } })(ROOT, 0);
  for (const [f] of logs.sort((a, b) => b[1] - a[1]).slice(0, 8)) more.push('', f, ...tail(f, 10));
  try { more.push('', path.join(ROOT, 'kit', 'supervisor.js'), ...fs.readFileSync(path.join(ROOT, 'kit', 'supervisor.js'), 'utf8').split(/\r?\n/).slice(0, 260).map(l => '   | ' + mask(l).slice(0, 220))); } catch (e) { more.push('supervisor.js: ' + e.code); }
}
const finish = (c, head) => { if (c) try { details(); } catch (e) { more.push('details: ' + e.message); } fs.writeFileSync(OUT, '\uFEFF' + [head, '', ...lines, ...more].join('\r\n') + '\r\n'); if (WIN) try { cp.spawn('notepad.exe', [OUT], { detached: true, stdio: 'ignore' }).unref(); } catch (e) {} say(c ? 'Finished - please send the Notepad page to Claude.' : 'All done.'); process.exit(c); };
const BAD = 'النتيجة: فيه حاجة محتاجة مراجعة. ابعت الصفحة دي كلها لـ Claude.';

(async () => {
  console.log('\n  Restarting the programs (about 30 seconds).\n');
  if (WIN && cp.spawnSync('net', ['session'], { stdio: 'ignore', windowsHide: true }).status !== 0) { add('البرنامج ده شغال من غير صلاحية مدير، فماعملتش أي حاجة.'); add('كليك يمين على restart.bat ← Run as administrator ← Yes.'); return finish(1, BAD); }
  const sup = procs().find(isSup);
  if (!sup) { add('مالقيتش supervisor.js شغال — ماعملتش أي حاجة.'); return finish(1, BAD); }
  ROOT = path.dirname(path.dirname((sup.cmd.match(/"([^"]*supervisor\.js)"|(\S*supervisor\.js)/) || []).slice(1).find(Boolean)));
  /* البرامج من ملفات run\*.env — بنقرا سطر PORT بس */
  const apps = fs.readdirSync(path.join(ROOT, 'run')).filter(f => /\.env$/i.test(f)).map(f => {
    const name = f.replace(/\.env$/i, ''), port = +((fs.readFileSync(path.join(ROOT, 'run', f), 'utf8').match(/^\s*(?:export\s+)?PORT\s*=\s*["']?(\d+)/m) || [])[1]) || 0;
    const dir = [path.join(ROOT, 'code', name), path.join(ROOT, 'code', name, 'web')].find(d => ['.auto-deploy.json', '.mizan-deploy.json'].some(x => fs.existsSync(path.join(d, x)))) || '';
    return { name, port, dir, t: TITLE[name] || name };
  });
  const state = a => { for (const f of ['.auto-deploy.json', '.mizan-deploy.json']) try { return JSON.parse(fs.readFileSync(path.join(a.dir, f), 'utf8')); } catch (e) {} return {}; };
  const was = new Map(); for (const a of apps) was.set(a, a.port ? await health(a.port) : null);
  /* تحت التحديث التلقائي = العملية بتاعته ليها عملية فرعية بنفس ملف الإعدادات */
  const auto = (a, P) => { const m = P.filter(p => p.cmd.toLowerCase().includes((path.sep + 'run' + path.sep + a.name + '.env').toLowerCase())); return m.some(p => m.some(q => q.ppid === p.pid)); };

  say('1/3 Finding the Windows task...');
  const T = psh('Get-ScheduledTask | Where-Object {($_.Actions|ForEach-Object{$_.Execute+" "+$_.Arguments}) -match "supervisor|MyApps"} | Select-Object TaskName,TaskPath,@{n="St";e={[string]$_.State}},@{n="Run";e={($_.Actions|ForEach-Object{$_.Execute+" "+$_.Arguments}) -join "; "}} | ConvertTo-Json -Compress').filter(x => x && x.TaskName), R = T.filter(x => x.St === 'Running');
  if (R.length !== 1) { add('مالقيتش مهمة واحدة واضحة بتشغّل البرامج، فماعملتش أي حاجة.'); T.forEach(x => add(`   ${x.TaskPath}${x.TaskName} = ${x.St} — ${mask(x.Run)}`)); return finish(1, BAD); }
  const q = v => "'" + String(v).replace(/'/g, "''") + "'", id = `-TaskName ${q(R[0].TaskName)} -TaskPath ${q(R[0].TaskPath)}`;
  const task = v => { const o = psh(`try{${v}-ScheduledTask ${id} -ErrorAction Stop|Out-Null; @{ok=1}|ConvertTo-Json -Compress}catch{@{ok=0;e=[string]$_}|ConvertTo-Json -Compress}`)[0]; return o && o.ok ? '' : (o && o.e) || 'مارديتش'; };
  /* كل اللي الـ supervisor مشغّله (حتى اللي مالوش .env زي برنامج مزامنة أورجا): لو فضل شغال بعد وقف المهمة نقفله، عشان مايبقاش فيه نسختين.
     أي برنامج تاني على الجهاز مش تحت الـ supervisor مابيتلمسش */
  const B = procs(), under = new Map(); for (let add1 = B.filter(isSup); add1.length;) { add1.forEach(p => under.set(p.pid, p.cmd)); add1 = B.filter(p => !under.has(p.pid) && under.has(p.ppid) && p.name !== 'conhost.exe'); }
  say('2/3 Stopping...');
  let e = task('Stop'); if (e) { add('ويندوز رفض يوقف المهمة، والبرامج شغالة زي ما هي: ' + e); return finish(1, BAD); }
  await sleep(1500);
  const envs = (ROOT + path.sep + 'run' + path.sep).toLowerCase();
  const ours = () => procs().filter(p => p.pid !== process.pid && ((under.has(p.pid) && under.get(p.pid) === p.cmd) || (isNode(p) && (isSup(p) || p.cmd.toLowerCase().includes(envs)))));
  for (let i = 0; i < 5; i++) { const l = ours(); if (!l.length) break; l.forEach(p => kill(p.pid)); await sleep(1000); }
  say('3/3 Starting...');
  e = task('Start'); if (e) { await sleep(3000); e = task('Start'); }
  if (e) add('ويندوز رفض يشغّل المهمة: ' + e);
  let left = apps.filter(a => a.port && (was.get(a) || a.dir)), P = []; const t0 = Date.now();
  while (left.length && Date.now() - t0 < BACK) {
    await sleep(2000); P = procs(); const next = [];
    for (const a of left) { const h = await health(a.port); a.h = h; a.auto = a.dir ? auto(a, P) : null; if (h && h.ok && a.auto !== false) say('    running: ' + a.name); else next.push(a); }
    left = next;
    if (Date.now() - t0 > 45e3 && !P.some(isSup)) { // الـ supervisor مااشتغلش: نشغّله بنفسنا عشان البرامج ماتفضلش واقفة
      add('المهمة ماشغّلتش supervisor.js، فشغّلته أنا مباشرة.'); cp.spawn(process.execPath, [path.join(ROOT, 'kit', 'supervisor.js')], { cwd: path.join(ROOT, 'kit'), detached: true, stdio: 'ignore', windowsHide: true }).unref(); await sleep(8000);
    }
  }
  let bad = e ? 1 : 0;
  for (const a of apps) {
    const v = (state(a).sha || '').slice(0, 7);
    if (!a.port) add(`■ ${a.t}: مالوش بورت — ماتأكدتش منه.`);
    else if (!a.dir) { if (a.h && a.h.ok) add(`■ ${a.t}: شغال (من غير تحديث تلقائي)`); else if (was.get(a) && was.get(a).ok) { add(`■ ${a.t}: ✕ مابيردش`); bad++; } else add(`■ ${a.t}: من غير تحديث تلقائي`); }
    else if (a.h && a.h.ok && a.auto) add(`■ ${a.t}: ✓ شغال بالتحديث التلقائي (نسخة ${v})`);
    else { add(`■ ${a.t}: ✕ ` + (a.h && a.h.ok ? 'شغال بس من غير التحديث التلقائي' : 'مابيردش')); bad++; }
  }
  finish(bad ? 1 : 0, bad ? BAD : 'النتيجة: كل البرامج شغالة بالتحديث التلقائي ✓');
})().catch(e => { add('حصلت مشكلة: ' + e.message); finish(1, BAD); });
}
