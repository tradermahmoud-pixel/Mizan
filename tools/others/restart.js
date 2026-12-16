'use strict';
/* إعادة تشغيل برامج السيرفر المحلي واحد واحد عشان التحديث التلقائي يشتغل (مرة واحدة بعد التركيب).
   البرامج كلها شغالة تحت C:\MyApps\kit\supervisor.js: بنقفل البرنامج وبنستنى الـ supervisor يرجّعه، ونتأكد من نسخته
   قبل ما ننقل للي بعده. لو مارجعش بنشغّله بنفس الأمر بتاعه ونقف. اللي شغال بالنسخة الجديدة أصلًا مابيتلمسش. */
const fs = require('fs'), path = require('path'), http = require('http'), cp = require('child_process');
const WIN = process.platform === 'win32', OUT = path.join(__dirname, 'restart-result.txt'), lines = [], add = m => lines.push(m), say = m => console.log('  ' + m);
const BACK = +process.env.RESTART_WAIT_MS || 90e3, sleep = ms => new Promise(r => setTimeout(r, ms));
const run = (f, a) => { try { return cp.execFileSync(f, a, { encoding: 'utf8', windowsHide: true, timeout: 60e3, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return ''; } };
const psh = s => { const t = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from('$ProgressPreference="SilentlyContinue";[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + s, 'utf16le').toString('base64')]); try { const j = JSON.parse(t.replace(/^\uFEFF/, '')); return Array.isArray(j) ? j : [j]; } catch (e) { return []; } };
const finish = c => { fs.writeFileSync(OUT, '\uFEFF' + lines.join('\r\n') + '\r\n'); if (WIN) try { cp.spawn('notepad.exe', [OUT], { detached: true, stdio: 'ignore' }).unref(); } catch (e) {} process.exit(c); };

const procs = () => WIN
  ? psh('Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress').map(p => ({ pid: p.ProcessId, ppid: p.ParentProcessId, cmd: p.CommandLine || '' }))
  : run('ps', ['-eo', 'pid=,ppid=,args=']).split('\n').map(l => l.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/)).filter(m => m && /^\S*node /.test(m[3])).map(m => ({ pid: +m[1], ppid: +m[2], cmd: m[3] }));
const ports = () => { const out = [];
  if (WIN) for (const l of (run('netstat', ['-ano', '-p', 'TCP']) + '\n' + run('netstat', ['-ano', '-p', 'TCPv6'])).split(/\r?\n/)) { const m = l.match(/^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/i); if (m) out.push([+m[1], +m[2]]); }
  else for (const l of run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN']).split('\n')) { const m = l.match(/^\S+\s+(\d+)\s.*:(\d+) \(LISTEN\)/); if (m) out.push([+m[2], +m[1]]); }
  return out; };
const health = port => new Promise(r => { const q = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: 5000 }, s => { s.resume(); s.on('end', () => r({ ok: s.statusCode === 200, ver: s.headers['x-app-version'] || s.headers['x-mizan-build'] || '' })); }); q.on('timeout', () => q.destroy()); q.on('error', () => r(null)); });
/* البرامج = عمليات node اللي أبوها supervisor.js وليها --env-file */
function apps() {
  const P = procs(), sup = P.filter(p => /[\\/]supervisor\.js/.test(p.cmd));
  return { sup, list: P.filter(p => sup.some(s => s.pid === p.ppid)).map(p => {
    const env = (p.cmd.match(/--env-file=("([^"]+)"|(\S+))/) || []); const f = env[2] || env[3] || ''; const name = path.basename(f).replace(/\.env$/i, '');
    return { ...p, env: f, name, args: p.cmd.replace(/^("[^"]*"|\S+)\s+/, '') };
  }).filter(a => a.name) };
}
const CODE = s => path.join(path.dirname(path.dirname((s.cmd.match(/"([^"]*supervisor\.js)"|(\S*supervisor\.js)/) || []).slice(1).find(Boolean))), 'code');
const TITLE = { mizan: 'ميزان', pharmacy: 'الجزار — الصيدلية والتوصيل', hq: 'الكاشير — لوحة الإدارة', wallet: 'محفظتي الذكية' };

/* البرامج شغالة بحساب SYSTEM: process.kill بيترفض (EPERM) حتى للمدير، وtaskkill /F بيقدر (بيفعّل SeDebugPrivilege) */
const why = [];
function kill(pid) {
  try { process.kill(pid); return true; } catch (e) { if (e.code === 'ESRCH') return true; why.push('node: ' + e.code); }
  for (const [f, a] of [['taskkill', ['/F', '/PID', String(pid)]], ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Stop-Process -Id ${pid} -Force -ErrorAction Stop`]]]) {
    const r = cp.spawnSync(f, a, { encoding: 'utf8', windowsHide: true, timeout: 60e3 });
    if (r.status === 0) return true; why.push(f + ': ' + String(r.stderr || (r.error && r.error.message) || r.status).trim().split(/\r?\n/)[0].slice(0, 160));
  }
  return false;
}
/* آخر حل: المهمة المجدولة اللي بتشغّل supervisor.js تقف وتشتغل (كل البرامج مع بعض) */
function restartTask() {
  const t = psh('Get-ScheduledTask | Where-Object {($_.Actions|ForEach-Object{$_.Execute+" "+$_.Arguments}) -match "supervisor|MyApps"} | Select-Object TaskName,TaskPath,@{n="St";e={[string]$_.State}} | ConvertTo-Json -Compress').filter(x => x && x.TaskName);
  const r = t.filter(x => x.St === 'Running'); if (r.length !== 1) { why.push('مهام supervisor الشغالة: ' + (t.map(x => x.TaskName + '=' + x.St).join(' , ') || 'مفيش')); return false; }
  const q = v => "'" + String(v).replace(/'/g, "''") + "'", id = `-TaskName ${q(r[0].TaskName)} -TaskPath ${q(r[0].TaskPath)}`;
  const o = psh(`try{Stop-ScheduledTask ${id} -ErrorAction Stop; Start-Sleep 3; Start-ScheduledTask ${id} -ErrorAction Stop; @{ok=1}|ConvertTo-Json -Compress}catch{Start-ScheduledTask ${id} -ErrorAction SilentlyContinue; @{ok=0;e=[string]$_}|ConvertTo-Json -Compress}`)[0];
  if (!o || !o.ok) why.push('المهمة ' + r[0].TaskName + ': ' + ((o && o.e) || 'مارديتش')); return !!(o && o.ok);
}

(async () => {
  console.log('\n  Restarting the programs one by one\n');
  // برنامج التركيب اختار خدمة ويندوز غلط (CNG Key Isolation): نتأكد إنها زي ما كانت
  if (WIN) { const s = psh('$s=Get-Service KeyIso; if($s.Status -ne "Running"){Start-Service KeyIso -ErrorAction SilentlyContinue; $s.Refresh()}; @{st=[string]$s.Status}|ConvertTo-Json -Compress')[0]; add((s && s.st === 'Running') ? '' : 'خدمة ويندوز CNG Key Isolation حالتها: ' + ((s && s.st) || 'مش معروفة'));  }
  const { sup, list } = apps();
  if (!sup.length || !list.length) { add('مالقيتش البرامج شغالة تحت supervisor.js — ماعملتش أي حاجة.'); procs().forEach(p => add('   ' + p.pid + ' ' + p.cmd.slice(0, 200))); return finish(1); }
  const admin = !WIN || cp.spawnSync('net', ['session'], { stdio: 'ignore', windowsHide: true }).status === 0;
  if (!admin) { add('البرنامج ده شغال من غير صلاحية مدير، فماعملتش أي حاجة.'); add('كليك يمين على restart.bat ← Run as administrator ← Yes.'); return finish(1); }
  const code = CODE(sup[0]); let bad = 0, stop = false, all = false;
  // البورتات قبل أي إعادة تشغيل (أرقام العمليات بتتغيّر بعدها)
  const P0 = procs(), L0 = ports();
  for (const a of list) { const kids = new Set([a.pid, ...P0.filter(p => p.ppid === a.pid).map(p => p.pid)]); a.port = (L0.find(x => kids.has(x[1])) || [])[0]; }
  for (const a of list) {
    const t = TITLE[a.name] || a.name; say(a.name + '...');
    const dir = [path.join(code, a.name), path.join(code, a.name, 'web')].find(d => fs.existsSync(path.join(d, '.auto-deploy.json')) || fs.existsSync(path.join(d, '.mizan-deploy.json')));
    const read = () => { for (const f of ['.auto-deploy.json', '.mizan-deploy.json']) try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) {} return null; };
    const want = () => read().sha.slice(0, 12);
    if (!dir) { add(`■ ${t}: مالوش تحديث تلقائي متركّب — ماتلمسش.`); say('    no auto-update here, skipped'); continue; }
    const port = a.port;
    if (!port) { add(`■ ${t}: ✕ مش لاقي البورت بتاعه — ماتلمسش.`); bad++; continue; }
    const h0 = await health(port);
    if (h0 && h0.ok && h0.ver === want()) { add(`■ ${t}: ✓ شغال بالتحديث التلقائي (نسخة ${want().slice(0, 7)})`); say('    already running the new version'); continue; }
    if (stop) { add(`■ ${t}: لسه على القديم — ماتلمسش عشان فيه برنامج قبله مارجعش لوحده.`); bad++; continue; }
    if (!all && !kill(a.pid)) {
      say('    closing it was refused, restarting the whole task (all programs, about 20 seconds)...');
      if (!restartTask()) { add(`■ ${t}: ✕ ماقدرتش أقفله، وهو شغال زي ما هو.`); why.forEach(w => add('     ' + w)); bad++; break; }
      all = true;
    }
    const t0 = Date.now(); let h = null, mine = false;
    while (Date.now() - t0 < BACK) {
      await sleep(1000); h = await health(port); if (h && h.ok && h.ver === want()) break;
      if (!mine && !all && Date.now() - t0 > BACK * 0.4 && !apps().list.some(x => x.name === a.name)) { // الـ supervisor مارجّعوش: نشغّله بنفس الأمر
        mine = stop = true; say('    starting it directly...');
        cp.spawn(process.execPath, a.args.match(/"[^"]*"|\S+/g).map(x => x.replace(/"/g, '')), { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true, env: process.env }).unref();
      }
    }
    if (h && h.ok && h.ver === want()) { add(`■ ${t}: ✓ اتعمله إعادة تشغيل وشغال بالتحديث التلقائي (نسخة ${want().slice(0, 7)})` + (mine ? ' — بس الـ supervisor مارجّعوش لوحده، وأنا اللي شغّلته' : '')); say('    running'); if (mine) bad++; }
    else { add(`■ ${t}: ✕ ` + (h && h.ok ? 'شغال بس على نسخة قديمة (' + (h.ver || '?') + ')' : 'لسه ماردّش بعد إعادة التشغيل')); say('    problem'); bad++; stop = true; }
  }
  lines.unshift(bad ? 'النتيجة: فيه حاجة محتاجة مراجعة. ابعت الصفحة دي لـ Claude.' : 'النتيجة: كل البرامج شغالة بالتحديث التلقائي ✓', '');
  finish(bad ? 1 : 0);
})().catch(e => { add('حصلت مشكلة: ' + e.message); add('ابعت الصفحة دي لـ Claude.'); finish(1); });
