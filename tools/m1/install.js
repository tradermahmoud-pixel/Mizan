'use strict';
if (require('fs').existsSync('C:\\MyApps\\updater\\updater.js')) { console.log('\n  Not needed: the separate updater is installed (tools/updater).\n'); process.exit(0); } // الطريقة القديمة
/* تركيب التحديث التلقائي لميزان على السيرفر المحلي — مرة واحدة.
   بيلاقي فولدر ميزان الشغال، يتأكد إن مفيش ملفات متعدّلة على الجهاز، ياخد نسخة احتياطية، ينزّل آخر نسخة
   من GitHub، ويفعّل deploy.js. لو فيه أي حاجة مش مطمّنة بيقف من غير ما يغيّر حاجة.
   النتيجة بتتكتب في result.txt (من غير أي كلمات سر). الشاشة السودا بالإنجليزي لأنها مابتعرضش عربي صح. */
const fs = require('fs'), path = require('path'), http = require('http'), cp = require('child_process'), crypto = require('crypto'), readline = require('readline');
const D = require('./deploy'), KNOWN = require('./known.json');
const WIN = process.platform === 'win32', OUT = path.join(__dirname, 'result.txt'), lines = [];
const say = m => console.log('  ' + m), add = m => lines.push(m);
const mask = s => String(s || '').replace(/([a-z][a-z0-9+]*:\/\/)[^\s"']+/gi, '$1***').replace(/((?:pass\w*|pwd|key|token|secret|database_url)["']?\s*[=: ]\s*)[^\s"']+/gi, '$1***');
const finish = code => { fs.writeFileSync(OUT, '﻿' + lines.join('\r\n') + '\r\n'); if (WIN && !process.env.MIZAN_TEST) try { cp.spawn('notepad.exe', [OUT], { detached: true, stdio: 'ignore' }).unref(); } catch (e) {} process.exit(code); };
const ask = q => new Promise(r => { const i = readline.createInterface({ input: process.stdin, output: process.stdout }); i.question('  ' + q + ' ', a => { i.close(); r(a.trim()); }); });

/* ---------- فولدر ميزان ---------- */
const SKIP = new Set(['node_modules', 'windows', '$recycle.bin', 'system volume information', '.git', '.mizan-deploy', 'winsxs', 'proc', 'sys']);
const isMizan = d => { try { return JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).name === 'mizan-server' && fs.existsSync(path.join(d, 'server.js')) && fs.existsSync(path.join(d, 'public', 'app.html')); } catch (e) { return false; } };
function search() {
  const roots = process.env.MIZAN_SEARCH ? [process.env.MIZAN_SEARCH] : 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(l => l + ':\\').filter(r => fs.existsSync(r));
  const found = []; let q = roots.map(r => [r, 0]);
  while (q.length) {
    const next = [];
    for (const [d, n] of q) {
      if (isMizan(d)) { found.push(d); continue; }
      if (n >= 8) continue;
      let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { continue; }
      for (const e of es) if (e.isDirectory() && !SKIP.has(e.name.toLowerCase()) && !/-mizan-backup-/.test(e.name)) next.push([path.join(d, e.name), n + 1]);
    }
    q = next;
  }
  return found;
}
/* أنهي نسخة اللي شغالة فعلًا؟ بنحط ملف تجربة في public وبنطلبه من بورتات node على الجهاز نفسه */
const run = (f, a) => { try { return cp.execFileSync(f, a, { encoding: 'utf8', windowsHide: true, timeout: 60e3, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return ''; } };
function ports() {
  if (process.env.MIZAN_PORTS) return process.env.MIZAN_PORTS.split(',').map(x => x.split(':').map(Number));
  const node = new Set([...run('tasklist', ['/FI', 'IMAGENAME eq node.exe', '/FO', 'CSV', '/NH']).matchAll(/^"[^"]*","(\d+)"/gm)].map(m => +m[1]));
  const all = new Map();
  for (const l of run('netstat', ['-ano', '-p', 'TCP']).split(/\r?\n/).concat(run('netstat', ['-ano', '-p', 'TCPv6']).split(/\r?\n/))) {
    const m = l.match(/^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/i); if (m && node.has(+m[2])) all.set(+m[1], +m[2]);
  }
  return [...all];
}
const fetchLocal = (port, p) => new Promise(r => { const q = http.get({ host: '127.0.0.1', port, path: p, timeout: 4000 }, s => { let b = ''; s.on('data', d => { if (b.length < 1e4) b += d; }); s.on('end', () => r({ body: b, build: s.headers['x-mizan-build'] || '' })); s.on('error', () => r(null)); }); q.on('timeout', () => q.destroy()); q.on('error', () => r(null)); });
async function live(dirs) {
  const ps = ports(); const name = 'mz-probe-' + crypto.randomBytes(5).toString('hex') + '.txt'; const tok = new Map();
  for (const d of dirs) { const t = crypto.randomBytes(8).toString('hex'); try { fs.writeFileSync(path.join(d, 'public', name), t); tok.set(t, d); } catch (e) { if (['EPERM', 'EACCES'].includes(e.code)) tok.denied = true; } }
  let hit = null;
  for (const [port, pid] of ps) { const r = await fetchLocal(port, '/' + name); if (r && tok.has(r.body)) { hit = { dir: tok.get(r.body), port, pid, build: r.build }; break; } }
  for (const d of tok.values()) try { fs.unlinkSync(path.join(d, 'public', name)); } catch (e) {}
  return { hit, denied: !!tok.denied };
}

/* ---------- ميزان بيشتغل إزاي (عشان نعيد تشغيله مرة) ---------- */
const ps = s => { const t = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from('$ProgressPreference="SilentlyContinue";[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + s, 'utf16le').toString('base64')]); try { const j = JSON.parse(t.replace(/^﻿/, '')); return Array.isArray(j) ? j : [j]; } catch (e) { return []; } };
function howRun(pid) {
  if (!WIN || !pid) return { kind: '?', chain: [] };
  const P = new Map(ps('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress').map(p => [p.ProcessId, p]));
  const chain = []; for (let p = P.get(pid); p && chain.length < 8 && !chain.includes(p); p = P.get(p.ParentProcessId)) chain.push(p);
  const svc = ps('Get-CimInstance Win32_Service -Filter "State=\'Running\'" | Where-Object {$_.ProcessId -gt 0} | Select-Object Name,DisplayName,ProcessId | ConvertTo-Json -Compress');
  // السلسلة بتقف عند أول برنامج من ويندوز نفسه: اللي فوقه مالوش علاقة (ورقم الأب ممكن يكون اتعاد استخدامه لـ lsass مثلًا)
  const SYS = /^(svchost|services|taskeng|taskhostw?|wininit|winlogon|lsass|smss|csrss|explorer|system)(\.exe)?$/i, cut = chain.findIndex(p => SYS.test(p.Name)); if (cut >= 0) chain.length = cut + 1;
  const own = chain.filter(p => !SYS.test(p.Name));
  const s = svc.find(x => own.some(p => p.ProcessId === x.ProcessId));
  if (s) return { kind: 'service', name: s.Name, title: s.DisplayName, chain };
  if (chain.some(p => /pm2/i.test(p.CommandLine || ''))) return { kind: 'pm2', chain };
  const top = chain[chain.length - 1], sch = svc.some(x => /^schedule$/i.test(x.Name) && chain.some(p => p.ProcessId === x.ProcessId));
  if (sch || (top && /^(svchost|taskeng)\.exe$/i.test(top.Name))) {
    const ts = ps('Get-ScheduledTask | Where-Object {$_.State -eq "Running"} | Select-Object TaskName,TaskPath,@{n="Run";e={($_.Actions|ForEach-Object{$_.Execute+" "+$_.Arguments+" "+$_.WorkingDirectory}) -join "; "}} | ConvertTo-Json -Compress');
    return { kind: 'task', tasks: ts.filter(t => !/^\\Microsoft\\/i.test(t.TaskPath || '')), chain };
  }
  return { kind: 'window', chain };
}
const waitBack = async (port, old) => { for (let i = 0; i < 90; i++) { await new Promise(r => setTimeout(r, 1000)); const r = await fetchLocal(port, '/healthz'); if (r && r.body === 'ok' && r.build && r.build !== old) return true; } return false; };

(async () => {
  console.log('\n  Mizan auto-update setup\n');
  if (+process.versions.node.split('.')[0] < 18) { add('نسخة Node على الجهاز قديمة (' + process.version + ') — ميزان محتاج 18 أو أحدث. ماتغيّرش أي حاجة.'); return finish(1); }
  say('1/5 Looking for the Mizan folder (may take a minute)...');
  const dirs = search();
  if (!dirs.length) { add('مالقيتش فولدر ميزان على الجهاز ده. ماتغيّرش أي حاجة.', ''); add('اتأكد إنك على جهاز M1 نفسه، وابعت الصورة دي لـ Claude.'); return finish(1); }
  const { hit, denied } = await live(dirs); let dir = hit && hit.dir;
  if (!dir && denied) { add('مفيش صلاحية أكتب في فولدر ميزان. ماتغيّرش أي حاجة.'); add('كليك يمين على install.bat واختار Run as administrator.'); dirs.forEach(d => add('   ' + d)); return finish(1); }
  if (!dir) {
    say('Mizan does not seem to be running from any folder found here:');
    dirs.forEach((d, i) => say(`   ${i + 1}) ${d}   (${fs.statSync(path.join(d, 'server.js')).mtime.toISOString().slice(0, 10)})`));
    add('لقيت فولدر ميزان، بس ماقدرتش أتأكد أنهي نسخة اللي شغالة. ماتغيّرش أي حاجة.'); dirs.forEach(d => add('   ' + d));
    add('افتح ميزان وسيبه شغال وشغّل install.bat تاني، أو ابعت الصورة دي لـ Claude.');
    const a = await ask('Type the number of the folder to use, or press Enter to stop:'); dir = dirs[+a - 1]; if (!dir) return finish(1); lines.length = 0;
  }
  say('    ' + dir);
  const prev = D.readState(dir);
  if (prev && hit && hit.build === prev.sha.slice(0, 12)) { add('✓ التحديث التلقائي متركّب وشغال على: ' + dir); add('مفيش حاجة مطلوبة منك.'); return finish(0); }

  say('2/5 Downloading the latest version from GitHub...');
  const sha = await D.remoteSha(), tree = await D.fetchTree(sha);
  say('3/5 Checking for files changed on this computer...');
  const pl = D.plan(dir, tree, p => [...(KNOWN[p] || []), ...(prev && prev.files[p] ? [prev.files[p]] : [])], prev ? prev.files : {});
  if (pl.conflict.length) {
    add('فيه ملفات في ميزان متعدّلة على الجهاز ده ومش زي اللي على GitHub، فوقفت من غير ما أغيّر أي حاجة:'); pl.conflict.forEach(f => add('   ' + path.join(dir, f)));
    add(''); add('ابعت الصورة دي لـ Claude عشان التعديلات دي ماتضيعش.'); return finish(1);
  }
  D.checkSyntax(dir, tree, pl.put);
  say('4/5 Backing up...');
  const bak = dir.replace(/[\\/]+$/, '') + '-mizan-backup-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  fs.cpSync(dir, bak, { recursive: true, filter: f => !['node_modules', '.mizan-deploy'].includes(path.basename(f)) });
  say('5/5 Installing...');
  const deps = pl.put.some(p => p === 'package.json' || p === 'package-lock.json'), undo = D.apply(dir, tree, pl, D.label(sha));
  try { if (deps) { say('    npm install...'); D.npmInstall(dir); } D.writeState(dir, { sha, files: D.hashes(tree), at: Date.now() }); }
  catch (e) { undo(); throw e; }
  add('✓ التحديث التلقائي اتركّب على ميزان.'); add('   الفولدر: ' + dir); add('   نسخة احتياطية: ' + bak); add('');

  const h = howRun(hit && hit.pid); let up = false;
  if (hit && (h.kind === 'service' || h.kind === 'pm2')) {
    const a = await ask('Mizan must restart once (about 10 seconds). Restart now? (Y/N)');
    if (/^y/i.test(a)) {
      say('Restarting...');
      if (h.kind === 'service') ps(`Restart-Service -Name '${h.name.replace(/'/g, "''")}' -Force`); else try { process.kill(hit.pid); } catch (e) {}
      up = await waitBack(hit.port, hit.build);
    }
  }
  if (up) { add('✓ ميزان اتقفل واتفتح وشغال بالنسخة الجديدة.'); add(''); add('خلاص، مفيش حاجة تانية مطلوبة. أي تعديل بعد كده هينزل لوحده خلال دقيقة تقريبًا.'); }
  else {
    add('باقي خطوة واحدة: اقفل ميزان وشغّله تاني مرة واحدة بس (الموظفين هيستنوا ثواني).'); add('');
    if (h.kind === 'service') add(`   ميزان شغال كخدمة ويندوز: افتح Services، دوّر على «${h.title || h.name}»، كليك يمين، Restart.`);
    else if (h.kind === 'task') { add('   ميزان شغال من Task Scheduler: كليك يمين على المهمة، End، وبعدها Run:'); (h.tasks || []).forEach(t => add('      ' + t.TaskName + '   ' + mask(t.Run))); }
    else if (h.kind === 'window') add('   ميزان شغال من شباك أسود: اقفله وشغّل نفس الملف اللي بتفتح منه ميزان.');
    else add('   شغّله بنفس الطريقة اللي بتشغّله بيها كل مرة.');
    add(''); add('لو مش عارف تعمل الخطوة دي، ابعت صورة من الصفحة دي لـ Claude.');
  }
  if (h.chain.length) { add(''); add('--- معلومات لـ Claude ---'); h.chain.forEach(p => add(`${p.ProcessId} ${p.Name} ${mask(p.CommandLine).slice(0, 300)}`)); }
  finish(0);
})().catch(e => { add('حصلت مشكلة، وملفات ميزان زي ما هي: ' + e.message); if (['EPERM', 'EACCES'].includes(e.code)) add('كليك يمين على install.bat واختار Run as administrator.'); add('ابعت الصورة دي لـ Claude.'); finish(1); });
