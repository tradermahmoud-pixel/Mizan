'use strict';
if (require('fs').existsSync('C:\\MyApps\\updater\\updater.js')) { console.log('\n  Not needed: the separate updater is installed (tools/updater).\n'); process.exit(0); } // الطريقة القديمة
/* تركيب التحديث التلقائي لباقي البرامج على السيرفر المحلي — مرة واحدة (ميزان ليه tools/m1).
   لكل برنامج في projects.json: يلاقي فولدره الشغال، يتأكد إن مفيش ملفات متعدّلة على الجهاز، ياخد نسخة احتياطية،
   ينزّل آخر نسخة من GitHub، ويفعّل autodeploy.js. أي برنامج فيه حاجة مش مطمّنة بيتساب زي ما هو والباقي بيكمّل.
   النتيجة في result.txt (من غير أي كلمات سر). الشاشة السودا بالإنجليزي لأنها مابتعرضش عربي صح. */
const fs = require('fs'), path = require('path'), http = require('http'), os = require('os'), cp = require('child_process'), crypto = require('crypto'), readline = require('readline');
const D = require('./autodeploy'), KNOWN = require('./known.json'), PROJECTS = require('./projects.json');
const WIN = process.platform === 'win32', OUT = path.join(__dirname, 'result.txt'), lines = [];
const say = m => console.log('  ' + m), add = m => lines.push(m);
const mask = s => String(s || '').replace(/([a-z][a-z0-9+]*:\/\/)[^\s"']+/gi, '$1***').replace(/((?:pass\w*|pwd|key|token|secret|database_url)["']?\s*[=: ]\s*)[^\s"']+/gi, '$1***');
const finish = code => { fs.writeFileSync(OUT, '﻿' + lines.join('\r\n') + '\r\n'); if (WIN && !process.env.AUTODEPLOY_TEST) try { cp.spawn('notepad.exe', [OUT], { detached: true, stdio: 'ignore' }).unref(); } catch (e) {} process.exit(code); };
let rl = null, typed = []; const wait = [];
const ask = q => new Promise(r => {
  if (!rl) { rl = readline.createInterface({ input: process.stdin }); rl.on('line', l => (wait.length ? wait.shift()(l.trim()) : typed.push(l.trim()))); rl.on('close', () => { typed.end = true; while (wait.length) wait.shift()(''); }); }
  process.stdout.write('  ' + q + ' '); if (typed.length) r(typed.shift()); else if (typed.end) r(''); else wait.push(r);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- الفولدرات ---------- */
const SKIP = new Set(['node_modules', 'windows', '$recycle.bin', 'system volume information', '.git', '.auto-deploy', '.mizan-deploy', 'winsxs', 'proc', 'sys']);
const has = (d, fl) => fl.every(x => fs.existsSync(path.join(d, x)));
const denied = []; let seenDirs = 0;
function search() {
  const roots = process.env.AUTODEPLOY_SEARCH ? [process.env.AUTODEPLOY_SEARCH] : 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(l => l + ':\\').filter(r => fs.existsSync(r));
  const found = {}, seen = new Set(); for (const p of PROJECTS) found[p.id] = [];
  let q = roots.map(r => [r, 0]);
  while (q.length) {
    const next = [];
    for (const [d, n] of q) {
      const k = WIN ? d.toLowerCase() : d; if (seen.has(k)) continue; seen.add(k); seenDirs++;
      const p = PROJECTS.find(x => has(d, x.marks)); if (p) { found[p.id].push(d); continue; }
      if (n >= 10) continue;
      let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { if (n < 5 && ['EPERM', 'EACCES'].includes(e.code)) denied.push(d); continue; }
      for (const e of es) {
        if (SKIP.has(e.name.toLowerCase()) || /-(mizan-)?backup-\d{8,}/.test(e.name)) continue;
        let f = path.join(d, e.name);
        // فولدرات OneDrive والـ junctions بتظهر لـ node كـ link
        if (!e.isDirectory()) { if (!e.isSymbolicLink()) continue; try { if (!fs.statSync(f).isDirectory()) continue; f = fs.realpathSync(f); } catch (x) { continue; } }
        next.push([f, n + 1]);
      }
    }
    q = next;
  }
  return found;
}
/* أنهي فولدر شغال فعلًا وعلى أنهي بورت؟ ملف تجربة في public بنطلبه من بورتات node على الجهاز نفسه */
const run = (f, a) => { try { return cp.execFileSync(f, a, { encoding: 'utf8', windowsHide: true, timeout: 60e3, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return ''; } };
function ports() {
  if (process.env.AUTODEPLOY_PORTS != null) return process.env.AUTODEPLOY_PORTS.split(',').filter(Boolean).map(x => x.split(':').map(Number));
  const node = new Set([...run('tasklist', ['/FI', 'IMAGENAME eq node.exe', '/FO', 'CSV', '/NH']).matchAll(/^"[^"]*","(\d+)"/gm)].map(m => +m[1])), all = new Map();
  for (const l of run('netstat', ['-ano', '-p', 'TCP']).split(/\r?\n/).concat(run('netstat', ['-ano', '-p', 'TCPv6']).split(/\r?\n/))) {
    const m = l.match(/^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/i); if (m && node.has(+m[2])) all.set(+m[1], +m[2]);
  }
  return [...all];
}
const fetchLocal = (port, p) => new Promise(r => { const q = http.get({ host: '127.0.0.1', port, path: p, timeout: 4000 }, s => { let b = ''; s.on('data', d => { if (b.length < 1e4) b += d; }); s.on('end', () => r({ body: b, code: s.statusCode, ver: s.headers['x-app-version'] || '' })); s.on('error', () => r(null)); }); q.on('timeout', () => q.destroy()); q.on('error', () => r(null)); });
async function live(dirs, ps) {
  const name = 'probe-' + crypto.randomBytes(5).toString('hex') + '.txt', tok = new Map(); let noWrite = false, hit = null;
  for (const d of dirs) { const t = crypto.randomBytes(8).toString('hex'); try { fs.writeFileSync(path.join(d, 'public', name), t); tok.set(t, d); } catch (e) { noWrite = true; } }
  for (const [port, pid] of ps) { const r = await fetchLocal(port, '/' + name); if (r && tok.has(r.body)) { hit = { dir: tok.get(r.body), port, pid, ver: r.ver }; break; } }
  for (const d of tok.values()) try { fs.unlinkSync(path.join(d, 'public', name)); } catch (e) {}
  return { hit, noWrite };
}

/* ---------- البرنامج بيشتغل إزاي (عشان نعيد تشغيله مرة) ---------- */
const psh = s => { const t = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from('$ProgressPreference="SilentlyContinue";[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + s, 'utf16le').toString('base64')]); try { const j = JSON.parse(t.replace(/^﻿/, '')); return Array.isArray(j) ? j : [j]; } catch (e) { return []; } };
let W = null;
function howRun(pid) {
  if (!WIN) return { kind: '?', chain: [] };
  W = W || {
    procs: new Map(psh('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress').map(p => [p.ProcessId, p])),
    svc: psh('Get-CimInstance Win32_Service -Filter "State=\'Running\'" | Where-Object {$_.ProcessId -gt 0} | Select-Object Name,DisplayName,ProcessId | ConvertTo-Json -Compress'),
    tasks: psh('Get-ScheduledTask | Where-Object {$_.State -eq "Running" -and $_.TaskPath -notlike "\\Microsoft\\*"} | Select-Object TaskName,@{n="Run";e={($_.Actions|ForEach-Object{$_.Execute+" "+$_.Arguments+" "+$_.WorkingDirectory}) -join "; "}} | ConvertTo-Json -Compress'),
  };
  const chain = []; for (let p = W.procs.get(pid); p && chain.length < 8 && !chain.includes(p); p = W.procs.get(p.ParentProcessId)) chain.push(p);
  // السلسلة بتقف عند أول برنامج من ويندوز نفسه: اللي فوقه مالوش علاقة (ورقم الأب ممكن يكون اتعاد استخدامه لـ lsass مثلًا)
  const SYS = /^(svchost|services|taskeng|taskhostw?|wininit|winlogon|lsass|smss|csrss|explorer|system)(\.exe)?$/i, cut = chain.findIndex(p => SYS.test(p.Name)); if (cut >= 0) chain.length = cut + 1;
  const s = W.svc.find(x => chain.some(p => p.ProcessId === x.ProcessId && !SYS.test(p.Name)));
  if (s) return { kind: 'service', name: s.Name, title: s.DisplayName, chain };
  if (chain.some(p => /pm2/i.test(p.CommandLine || ''))) return { kind: 'pm2', chain };
  const top = chain[chain.length - 1];
  if (top && /^(svchost|taskeng|services|wininit)\.exe$/i.test(top.Name)) return { kind: 'task', tasks: W.tasks, chain };
  return { kind: 'window', chain };
}
const waitBack = async (port, sha) => { for (let i = 0; i < 90; i++) { await sleep(1000); const r = await fetchLocal(port, '/healthz'); if (r && r.code === 200 && r.ver === sha.slice(0, 12)) return true; } return false; };

/* ---------- برنامج واحد ---------- */
async function one(p, dirs, ps, token) {
  add('■ ' + p.title);
  const prob = (...m) => { m.forEach(x => add('   ' + x)); add(''); say('    stopped - details in result.txt'); return null; };
  if (!dirs.length) return prob('✕ مالقيتش فولدر البرنامج على الجهاز ده.');
  const { hit, noWrite } = await live(dirs, ps); let dir = hit && hit.dir;
  if (!dir && noWrite) return prob('✕ مفيش صلاحية أكتب في الفولدر: ' + dirs.join(' ; '), 'شغّل install.bat تاني ووافق على طلب الصلاحية.');
  if (!dir) return prob('✕ لقيت الفولدر بس البرنامج مش شغال منه دلوقتي، فماغيّرتش حاجة:', ...dirs.map(d => '   ' + d), 'شغّل البرنامج وبعدها شغّل install.bat تاني.');
  say('    folder: ' + dir);
  const prev = D.readState(dir);
  if (prev && hit.ver && hit.ver === prev.sha.slice(0, 12)) {
    if (p.private && token && prev.token !== token) D.writeState(dir, { ...prev, token });
    add('   ✓ متركّب وشغال من قبل: ' + dir); add(''); say('    already installed'); return { p, ok: true };
  }
  const c = { id: p.id, title: p.title, repo: p.repo, branch: p.branch, sub: p.sub, ...(p.private ? { token } : {}) };
  const sha = await D.remoteSha(c), tree = await D.fetchTree(c, sha), known = KNOWN[p.id] || {};
  const pl = D.plan(dir, tree, f => [...(known[f] || []), ...(prev && prev.files[f] ? [prev.files[f]] : [])], prev ? prev.files : {});
  if (pl.conflict.length) return prob('✕ فيه ملفات متعدّلة على الجهاز ده ومش زي اللي على GitHub، فماغيّرتش حاجة:', ...pl.conflict.map(f => '   ' + path.join(dir, f)));
  D.checkSyntax(dir, tree, pl.put);
  const bak = dir.replace(/[\\/]+$/, '') + '-backup-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  fs.cpSync(dir, bak, { recursive: true, filter: f => !(path.dirname(f) === path.resolve(dir) && ['node_modules', '.auto-deploy', '.git', 'data'].includes(path.basename(f))) });
  const deps = pl.put.some(f => f === 'package.json' || f === 'package-lock.json') && fs.existsSync(path.join(dir, 'node_modules')), undo = D.apply(dir, tree, pl, D.label(sha));
  try { if (deps) { say('    npm install...'); D.npmInstall(dir); } D.writeState(dir, { ...c, sha, files: D.hashes(tree), at: Date.now() }); }
  catch (e) { undo(); throw e; }
  say('    installed');
  add('   ✓ اتركّب: ' + dir); add('   نسخة احتياطية: ' + bak);
  const r = { p, ok: true, hit, sha, at: lines.length, how: howRun(hit.pid) }; add(''); return r;
}

(async () => {
  console.log('\n  Auto-update setup: ' + PROJECTS.map(p => p.en).join(', ') + '\n');
  if (+process.versions.node.split('.')[0] < 18) { add('نسخة Node على الجهاز قديمة (' + process.version + ') — لازم 18 أو أحدث. ماتغيّرش أي حاجة.'); return finish(1); }
  say('Looking for the program folders (may take a minute)...');
  const found = search(), ps = ports();
  for (const p of PROJECTS) say(`    ${found[p.id].length ? 'found    ' : 'NOT found'}  ${p.en}`);

  // مفتاح قراءة بس للريبوهات المقفولة — بيتكتب هنا على الجهاز ومابيطلعش منه
  let token = ''; const priv = PROJECTS.filter(p => p.private && found[p.id].length);
  if (priv.length) {
    const old = priv.flatMap(p => found[p.id]).map(d => (D.readState(d) || {}).token).find(Boolean) || '';
    const test = async t => { const bad = []; for (const p of priv) try { await D.remoteSha({ ...p, token: t }); } catch (e) { if (!e.http) throw new Error('مفيش اتصال بـ GitHub: ' + e.message); bad.push(p); } return bad; };
    if (old && !(await test(old)).length) token = old;
    for (let i = 0; !token && i < 5; i++) {
      console.log('\n  ' + priv.map(p => p.en).join(' and ') + ': private on GitHub, a read-only key is needed.');
      const t = (await ask('Paste the GitHub key here and press Enter (or just Enter to skip):')).replace(/\s/g, ''); if (!t) break;
      console.clear(); // المفتاح مايبانش في صورة الشاشة
      const bad = await test(t); if (!bad.length) token = t; else say('The key does not open: ' + bad.map(p => p.repo.split('/')[1]).join(', ') + ' - check "Only select repositories" and "Contents: Read-only".');
    }
    console.log('');
  }
  const done = [];
  for (const p of PROJECTS) {
    say(p.en + '...');
    if (p.private && !token && found[p.id].length) { add('■ ' + p.title); add('   ✕ اتساب: محتاج مفتاح GitHub.'); add(''); say('    skipped (no key)'); continue; }
    const n = lines.length;
    try { const r = await one(p, found[p.id], ps, token); if (r) done.push(r); } catch (e) { lines.length = n; add('■ ' + p.title); add('   ✕ حصلت مشكلة والبرنامج زي ما هو: ' + e.message); add(''); say('    problem - details in result.txt'); }
  }

  const need = done.filter(r => r.hit); let auto = need.filter(r => ['service', 'pm2'].includes(r.how.kind));
  if (auto.length && !/^y/i.test(await ask('\n  ' + auto.map(r => r.p.en).join(', ') + ' must restart once (about 10 seconds). Restart now? (Y/N)'))) auto = [];
  let shift = 0; const put = (r, ...m) => { lines.splice(r.at + shift, 0, ...m.map(x => '   ' + x)); shift += m.length; };
  for (const r of need) {
    const h = r.how;
    if (auto.includes(r)) {
      say('Restarting ' + r.p.en + '...');
      if (h.kind === 'service') psh(`Restart-Service -Name '${h.name.replace(/'/g, "''")}' -Force`); else try { process.kill(r.hit.pid); } catch (e) {}
      if (await waitBack(r.hit.port, r.sha)) { put(r, '✓ اتعمله إعادة تشغيل وشغال. خلاص.'); say('    running'); continue; }
      say('    did not come back yet - see result.txt');
    }
    put(r, '← باقي خطوة: اقفل البرنامج ده وشغّله تاني مرة واحدة.');
    if (h.kind === 'service') put(r, `   من Services: «${h.title || h.name}» ← كليك يمين ← Restart`);
    else if (h.kind === 'task') put(r, '   من Task Scheduler: كليك يمين على المهمة ← End وبعدها Run', ...(h.tasks || []).map(t => '      ' + t.TaskName + '   ' + mask(t.Run)));
    else if (h.kind === 'window') put(r, '   اقفل الشباك الأسود بتاعه وشغّل نفس الملف اللي بيفتح منه');
    put(r, ...h.chain.map(x => `   [${x.ProcessId} ${x.Name}] ${mask(x.CommandLine).slice(0, 220)}`));
  }
  const left = PROJECTS.length - done.length;
  lines.unshift(left ? `النتيجة: ${done.length} من ${PROJECTS.length} اتركّبوا. ابعت الصفحة دي لـ Claude.` : 'النتيجة: كل البرامج اتركّبت. ابعت صورة من الصفحة دي لـ Claude.', '');
  if (left) {
    add('--- معلومات لـ Claude ---'); add(`الجهاز: ${os.hostname()} | node ${process.version} | فولدرات اتفحصت: ${seenDirs} | بورتات: ${ps.map(x => x.join(':')).join(' ')}`);
    if (denied.length) add('ماعرفتش أدخل: ' + denied.slice(0, 10).join(' ; '));
    const px = psh('Get-CimInstance Win32_Process | Where-Object {$_.Name -match "^(node|docker|com.docker|nssm)"} | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress').filter(x => x.ProcessId !== process.pid);
    px.slice(0, 25).forEach(x => add(`   ${x.ProcessId} ${x.Name} ${mask(x.CommandLine).slice(0, 220)}`));
  }
  finish(left ? 1 : 0);
})().catch(e => { add('حصلت مشكلة: ' + e.message); add('ابعت الصفحة دي لـ Claude.'); finish(1); });
