'use strict';
/* تجربة برنامج التحديث من غير ويندوز ولا GitHub: node tools/updater/test.js
   لو شغالة كـ root: البرامج بتشتغل بمستخدم nobody اللي مايقدرش يكتب في الكود (زي LOCAL SERVICE على M1). */
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), cp = require('child_process'), assert = require('assert');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'updtest-')), ROOT = path.join(T, 'MyApps'), j = (...p) => path.join(ROOT, ...p), ROOTUSER = process.getuid && process.getuid() === 0, NOBODY = 65534;
const sleep = ms => new Promise(r => setTimeout(r, ms)), w = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const git = (d, ...a) => cp.execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const TOKEN = 'github_pat_TESTSECRET', PORTS = { mizan: 4101, pharmacy: 4102, hq: 4103, wallet: 4104 }, GH = 4100;
const repos = { mizan: 'o/Mizan', pharmacy: 'o/P', hq: 'o/HQ.', wallet: 'o/W' }, branch = { wallet: 'feature' }, sub = { wallet: 'web' }, priv = ['hq', 'wallet'];
const server = (v, extra = '') => `const http=require('http');const V=${JSON.stringify(v)};${extra}\nhttp.createServer((q,s)=>{s.setHeader('x-v',V);if(q.url==='/w'){try{require('fs').writeFileSync(__dirname+'/hack','x');s.end('wrote')}catch(e){s.end(e.code)}}else s.end('ok')}).listen(+process.env.PORT);\n`;
const R = id => path.join(T, 'repo', id);
function commit(id, files, msg) { for (const [p, s] of Object.entries(files)) { const f = path.join(R(id), sub[id] || '', p); if (s === null) fs.rmSync(f); else w(f, s); } git(R(id), 'add', '-A'); git(R(id), 'commit', '-qm', msg || 'c'); return git(R(id), 'rev-parse', 'HEAD'); }
const blob = b => require('./updater').blob(b);
const get = (port, p = '/healthz') => new Promise(r => http.get({ host: '127.0.0.1', port, path: p, timeout: 3000 }, s => { let b = ''; s.on('data', d => { b += d; }); s.on('end', () => r({ b, v: s.headers['x-v'] })); }).on('error', () => r(null)).on('timeout', function () { this.destroy(); }));
const until = async (f, ms, what) => { for (const t = Date.now(); Date.now() - t < ms;) { const x = await f(); if (x) return x; await sleep(300); } throw new Error('timeout: ' + what + '\n' + fs.readFileSync(j('updater', 'log.txt'), 'utf8')); };
const status = id => { try { return JSON.parse(fs.readFileSync(j('update-status', 'status.json'), 'utf8')).apps.find(a => a.id === id); } catch (e) { return null; } };
const started = id => JSON.parse(fs.readFileSync(j('control', 'status.json'), 'utf8')).procs[id].startedAt;
let hits = [], cut = false;
const gh = http.createServer((q, s) => {
  const id = Object.keys(repos).find(k => q.url.includes('/' + repos[k] + '/')), a = q.headers.authorization || ''; hits.push(q.url);
  if (q.url.startsWith('/dl/')) { assert(!a, 'token sent to another host'); const [, , i, sha] = q.url.split('/'); return s.end(cp.execFileSync('git', ['-C', R(i), 'archive', '--format=tar.gz', '--prefix=x-' + sha + '/', sha], { maxBuffer: 1e9 })); }
  if (!id) { s.statusCode = 404; return s.end(); }
  const ok = !priv.includes(id) || a === 'Bearer ' + TOKEN || a === 'Basic ' + Buffer.from('x-access-token:' + TOKEN).toString('base64'); if (!ok) { s.statusCode = 404; return s.end(); }
  if (q.url.includes('info/refs')) return s.end(`001e# service\n0000003f${git(R(id), 'rev-parse', 'HEAD')} refs/heads/${branch[id] || 'main'}\n0000`);
  const sha = q.url.split('/').pop(); if (cut) { cut = false; s.setHeader('content-length', 999999); s.write('x'); return s.socket.destroy(); }
  s.statusCode = 302; s.setHeader('location', `http://localhost:${GH}/dl/${id}/${sha}`); s.end();
}).listen(GH);
/* نسخة مختصرة من C:\MyApps\kit\supervisor.js بنفس القواعد */
const SUP = `const fs=require('fs'),path=require('path'),{spawn}=require('child_process');const C=${JSON.stringify(j('control'))},P={};const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function keep(id,cwd){const me=P[id]={fails:0,child:null,startedAt:0,restarts:0};for(;;){const env={...process.env};delete env.PORT;const c=spawn(process.execPath,['--env-file='+${JSON.stringify(j('run'))}+'/'+id+'.env','server.js'],{cwd,env,stdio:'ignore'});me.child=c;me.startedAt=Date.now();await new Promise(r=>c.on('exit',r));me.child=null;if(me.asked){me.asked=false;me.fails=0;continue}me.restarts++;me.fails=Date.now()-me.startedAt>60000?1:me.fails+1;await sleep(Math.min(8,2**me.fails)*1000)}}
setInterval(()=>{if(process.env.DEAF)return;for(const f of fs.readdirSync(C)){const m=/^(restart|stop)-([a-z]+)$/.exec(f);if(!m)continue;fs.rmSync(path.join(C,f),{force:true});const p=P[m[2]];if(p&&p.child){p.asked=true;p.child.kill()}}},1500);
setInterval(()=>{try{fs.writeFileSync(C+'/status.json',JSON.stringify({at:Date.now(),pid:process.pid,procs:Object.fromEntries(Object.entries(P).map(([k,p])=>[k,{pid:p.child?p.child.pid:null,startedAt:p.startedAt,restarts:p.restarts,waiting:null}]))}))}catch(e){}},1500);
for(const [i,d] of JSON.parse(process.env.APPS))keep(i,d);`;
const dirOf = id => j('code', id, sub[id] || '');
let sup, upd; const kill = p => { if (p) try { process.kill(-p.pid, 'SIGKILL'); } catch (e) {} };
const asUser = ROOTUSER ? { uid: NOBODY, gid: NOBODY } : {};
function startSup(env = {}) { sup = cp.spawn(process.execPath, [j('kit', 'supervisor.js')], { detached: true, stdio: 'ignore', env: { PATH: process.env.PATH, APPS: JSON.stringify(Object.keys(PORTS).map(i => [i, dirOf(i)])), ...env }, ...asUser }); }
const ENV = { ...process.env, UPD_GIT: `http://127.0.0.1:${GH}/`, UPD_API: `http://127.0.0.1:${GH}/`, UPD_PUB: `http://127.0.0.1:${GH}/`, UPD_POLL_MS: '3000', UPD_STEADY_MS: '5000', UPD_UP_MS: '25000' };
function startUpd(o = {}) { upd = cp.spawn(process.execPath, [j('updater', 'updater.js')], { detached: true, stdio: 'ignore', env: ENV, ...o }); return upd; }
const install = (sys, env = {}) => { w(path.join(T, 'sys.js'), sys); const d = path.join(T, 'dl'); fs.mkdirSync(d, { recursive: true }); for (const f of ['updater.js', 'install.js', 'win.js']) fs.copyFileSync(path.join(__dirname, f), path.join(d, f)); w(path.join(d, 'known.json'), JSON.stringify({ mizan: { 'public/a.js': [blob(Buffer.from('fixed by tool\n'))] } })); return new Promise(r => { const k = cp.spawn(process.execPath, [path.join(d, 'install.js')], { env: { ...ENV, UPD_ROOT: ROOT, UPD_SYS: path.join(T, 'sys.js'), UPD_WATCH_MS: '5000', ...env }, stdio: 'inherit' }); k.on('exit', c => r({ c, out: fs.readFileSync(path.join(d, 'install-result.txt'), 'utf8') })); }); };
const SYS = (o = '') => `const fs=require('fs'),cp=require('child_process');let k;module.exports={admin:()=>true,node:()=>process.execPath,open(){},lock:d=>fs.chmodSync(d,0o700),acl:d=>(fs.statSync(d).mode&0o777).toString(8),locked:t=>t==='700',createTask(n,js){module.exports.t=[n,js]},runTask(){k=cp.spawn(module.exports.t[0],[module.exports.t[1]],{detached:true,stdio:'ignore'});k.unref();fs.writeFileSync(${JSON.stringify(path.join(T, 'upd.pid'))},String(k.pid))},stopTask(){},removeTask(){fs.writeFileSync(${JSON.stringify(path.join(T, 'removed'))},'1');if(k)try{process.kill(-k.pid,'SIGKILL')}catch(e){}},taskState:()=>'Running',${o}};`;
const step = m => console.log('• ' + m);

(async () => {
  fs.chmodSync(T, 0o755); const v1 = {};
  for (const id of Object.keys(PORTS)) {
    fs.mkdirSync(R(id), { recursive: true }); git(R(id), 'init', '-q', '-b', branch[id] || 'main'); if (sub[id]) w(path.join(R(id), 'other.txt'), 'x');
    v1[id] = commit(id, { 'package.json': '{"name":"x"}', 'server.js': server('1'), 'public/a.js': 'one\n', 'public/فاتورة.txt': 'عربي', 'old.txt': 'old' });
    fs.cpSync(path.join(R(id), sub[id] || ''), dirOf(id), { recursive: true, filter: f => !/\/\.git(\/|$)/.test(f) });
    const files = {}; for (const p of ['package.json', 'server.js', 'public/a.js', 'public/فاتورة.txt', 'old.txt']) files[p] = blob(fs.readFileSync(path.join(dirOf(id), p)));
    const st = id === 'mizan' ? { sha: v1[id], files } : { repo: repos[id], branch: branch[id] || 'main', sub: sub[id] || '', token: priv.includes(id) ? TOKEN : '', title: id, id: 'x-' + id, sha: v1[id], files };
    if (id === 'mizan') st.repo = repos.mizan;
    w(path.join(dirOf(id), id === 'mizan' ? '.mizan-deploy.json.off' : '.auto-deploy.json.off'), JSON.stringify(st)); w(j('run', id + '.env'), 'PORT=' + PORTS[id] + '\n');
  }
  fs.writeFileSync(path.join(dirOf('pharmacy'), 'public/a.js'), 'one\r\n'); // نهايات سطور ويندوز
  fs.writeFileSync(path.join(dirOf('mizan'), 'public/a.js'), 'fixed by tool\n'); // أداة إصلاح حطت نسخة أحدث
  w(j('kit', 'supervisor.js'), SUP); fs.mkdirSync(j('control')); fs.mkdirSync(j('logs')); if (ROOTUSER) for (const d of ['control', 'logs']) fs.chownSync(j(d), NOBODY, NOBODY);
  startSup(); await until(async () => (await Promise.all(Object.values(PORTS).map(p => get(p)))).every(Boolean), 15000, 'apps up').catch(e => { throw e; }); await sleep(2000);
  if (ROOTUSER) { step('البرامج نفسها مابتكتبش في الكود: ' + (await get(PORTS.hq, '/w')).b); assert.equal((await get(PORTS.hq, '/w')).b, 'EACCES'); }

  step('تركيب فاشل (ويندوز رفض المهمة): مفيش حاجة بتتغير');
  let x = await install(SYS(`runTask(){throw new Error('no')}`)); assert.equal(x.c, 1); assert(/ماتركبش/.test(x.out)); assert(fs.existsSync(path.join(dirOf('hq'), '.auto-deploy.json.off'))); assert.equal((await get(PORTS.hq)).v, '1');
  step('التركيب، وفيه نسخة مستنية للكاشير (ريبو مقفول)');
  const h2 = commit('hq', { 'server.js': server('2'), 'public/a.js': 'two\n', 'new/b.js': 'x=1\n', 'old.txt': null });
  x = await install(SYS()); console.log(x.out.split('--- ')[0].trim()); assert.equal(x.c, 0, x.out); assert(!x.out.includes('TESTSECRET'));
  assert.equal((await get(PORTS.hq)).v, '2'); assert(!fs.existsSync(path.join(dirOf('hq'), 'old.txt'))); assert(fs.existsSync(path.join(dirOf('hq'), 'new/b.js'))); assert.equal(status('hq').sha, h2);
  assert(!cp.spawnSync('grep', ['-rl', 'TESTSECRET', j('code'), j('control'), j('update-status'), j('logs')], { encoding: 'utf8' }).stdout, 'token readable');
  assert.equal(fs.statSync(j('updater')).mode & 0o777, 0o700); const iupd = +fs.readFileSync(path.join(T, 'upd.pid'), 'utf8');

  step('تعديل جديد على ميزان بينزل لوحده'); let s0 = started('pharmacy');
  let c = commit('mizan', { 'server.js': server('2'), 'public/a.js': 'newer\n', 'package.json': '{"name":"x","version":"2.0.0"}' }); await until(() => status('mizan').sha === c, 40000, 'mizan 2'); assert.equal((await get(PORTS.mizan)).v, '2'); assert.equal(started('pharmacy'), s0, 'other app restarted');
  step('فولدر فرعي + فرع مختلف (المحفظة)'); c = commit('wallet', { 'server.js': server('2') }); await until(() => status('wallet').sha === c, 40000, 'wallet 2'); assert.equal((await get(PORTS.wallet)).v, '2');
  step('برنامج بيفتح ببطء (4 ثواني): بيتحدّث عادي'); c = commit('wallet', { 'server.js': server('2s', 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,4000);') }); await until(() => status('wallet').sha === c, 45000, 'slow start'); assert.equal((await get(PORTS.wallet)).v, '2s');
  step('ملف بنهايات سطور ويندوز مابيتحسبش تعديل'); c = commit('pharmacy', { 'public/a.js': 'two\n' }); await until(() => status('pharmacy').sha === c, 40000, 'crlf'); assert.equal(fs.readFileSync(path.join(dirOf('pharmacy'), 'public/a.js'), 'utf8'), 'two\n');

  step('نسخة بتقع بعد 3 ثواني: بيرجع للقديمة ومابيكررش');
  c = commit('mizan', { 'server.js': server('3', 'setTimeout(()=>process.exit(1),3000);'), 'bad.txt': 'b' }); await until(() => { const l = status('mizan').last; return l && !l.ok && l.sha === c; }, 90000, 'rollback'); await sleep(7000);
  assert.equal((await get(PORTS.mizan)).v, '2'); assert(!fs.existsSync(path.join(dirOf('mizan'), 'bad.txt'))); s0 = started('mizan'); await sleep(8000); assert.equal(started('mizan'), s0, 'retry loop'); console.log('   ' + status('mizan').last.msg);
  step('غلط كتابة في الكود: البرنامج مابيتلمسش'); c = commit('mizan', { 'server.js': 'const a = ;' }); await until(() => status('mizan').last.sha === c, 30000, 'syntax'); assert.equal(started('mizan'), s0); assert.equal((await get(PORTS.mizan)).v, '2'); console.log('   ' + status('mizan').last.msg);
  step('التصليح بينزل بعدها'); c = commit('mizan', { 'server.js': server('4'), 'bad.txt': null }); await until(() => status('mizan').sha === c, 40000, 'fixed'); assert.equal((await get(PORTS.mizan)).v, '4'); assert(status('mizan').last.ok);

  step('ملف متعدّل على الجهاز نفسه: التحديث بيقف ومابيضيعش التعديل'); fs.writeFileSync(path.join(dirOf('wallet'), 'public/a.js'), 'manual'); c = commit('wallet', { 'public/a.js': 'three\n' }); await until(() => status('wallet').last.sha === c && !status('wallet').last.ok, 30000, 'conflict'); assert.equal(fs.readFileSync(path.join(dirOf('wallet'), 'public/a.js'), 'utf8'), 'manual');
  step('«حدّث دلوقتي» بعد رجوع الملف'); fs.writeFileSync(path.join(dirOf('wallet'), 'public/a.js'), 'one\n'); w(j('control', 'check-update'), ''); await until(() => status('wallet').sha === c, 40000, 'forced'); assert(!fs.existsSync(j('control', 'check-update')));
  step('التحميل اتقطع: بيجرب تاني لوحده'); cut = true; c = commit('hq', { 'server.js': server('5') }); await until(() => status('hq').sha === c, 60000, 'cut download'); assert.equal((await get(PORTS.hq)).v, '5');

  step('الكهربا قطعت في نص التحديث: بيرجع ويكمل'); c = commit('mizan', { 'server.js': server('5'), 'extra.txt': 'e' });
  await until(() => fs.existsSync(path.join(dirOf('mizan'), 'extra.txt')), 30000, 'mid'); process.kill(iupd, 'SIGKILL'); await sleep(500); assert(JSON.parse(fs.readFileSync(j('updater', 'apps', 'mizan.json'))).pending); assert.notEqual(status('mizan').sha, c);
  startUpd(); await until(() => status('mizan').sha === c, 60000, 'after power cut'); assert.equal((await get(PORTS.mizan)).v, '5'); assert(!JSON.parse(fs.readFileSync(j('updater', 'apps', 'mizan.json'))).pending);

  step('supervisor مابيستلمش الطلب: بيقفل العملية بعد ما يتأكد منها'); kill(sup); await sleep(500); startSup({ DEAF: '1' }); await sleep(4000); c = commit('pharmacy', { 'server.js': server('6') }); await until(() => status('pharmacy').sha === c, 80000, 'deaf'); assert.equal((await get(PORTS.pharmacy)).v, '6'); assert(!fs.existsSync(j('control', 'restart-pharmacy')));
  step('supervisor واقف (الجهاز لسه بيفتح): بيستنى ومايفشّلش النسخة'); kill(sup); cp.spawnSync('pkill', ['-9', '-f', j('run')]); await sleep(32000); c = commit('hq', { 'server.js': server('7') }); await sleep(8000); assert.notEqual(status('hq').last.sha, c); startSup(); await until(() => status('hq').sha === c, 60000, 'after boot'); assert.equal((await get(PORTS.hq)).v, '7');

  step('اختصار مزروع جوه فولدر البرنامج: بيرفض يكتب برّه'); const out = path.join(T, 'outside'); fs.mkdirSync(out); fs.rmSync(path.join(dirOf('wallet'), 'public'), { recursive: true }); fs.symlinkSync(out, path.join(dirOf('wallet'), 'public')); c = commit('wallet', { 'public/a.js': 'evil\n' }); await until(() => status('wallet').last.sha === c && !status('wallet').last.ok, 30000, 'symlink'); assert.equal(fs.readdirSync(out).length, 0); console.log('   ' + status('wallet').last.msg.slice(0, 60));
  if (ROOTUSER) {
    step('برنامج التحديث ممنوع من الكتابة (عطل 17/12): البرامج مابتتأثرش'); kill(upd); await sleep(300); fs.chmodSync(j('updater'), 0o755); cp.execFileSync('chmod', ['-R', 'a+rX', j('updater')]); s0 = started('pharmacy'); commit('pharmacy', { 'server.js': server('8') }); startUpd(asUser); await sleep(20000);
    assert.equal(started('pharmacy'), s0); assert.equal((await get(PORTS.pharmacy)).v, '6'); for (const p of Object.values(PORTS)) assert(await get(p));
  }
  console.log('\n✓ كل التجارب نجحت'); end(0);
})().catch(e => { console.error('\n✕', e.stack); try { console.error(fs.readFileSync(j('updater', 'log.txt'), 'utf8').slice(-2500)); } catch (x) {} end(1); });
function end(c) { kill(upd); kill(sup); cp.spawnSync('pkill', ['-9', '-f', T]); if (!c) fs.rmSync(T, { recursive: true, force: true }); process.exit(c); }
