'use strict';
/* أوامر ويندوز بتاعة التركيب (صلاحيات الفولدر ومهمة Task Scheduler). منفصلة عشان الباقي يتجرب من غير ويندوز. */
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const TASK = 'MyApps Updater';
const run = (f, a) => { const r = cp.spawnSync(f, a, { encoding: 'utf8', windowsHide: true, timeout: 120e3 }); return { ok: r.status === 0, out: (String(r.stdout || '') + String(r.stderr || (r.error && r.error.message) || '')).trim() }; };
const need = r => { if (!r.ok) throw new Error(r.out.split(/\r?\n/).slice(-2).join(' ') || 'failed'); return r.out; };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xml = (node, js, dir) => `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Updates the programs in C:\\MyApps from GitHub</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger><Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>2026-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>
    <BootTrigger><Enabled>true</Enabled><Delay>PT1M</Delay></BootTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Enabled>true</Enabled>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>${esc(node)}</Command><Arguments>${esc('"' + js + '"')}</Arguments><WorkingDirectory>${esc(dir)}</WorkingDirectory></Exec></Actions>
</Task>`;
module.exports = {
  /* المهمة بصلاحية النظام، فلازم node يكون من Program Files (محدش غير المديرين يقدر يبدّله) */
  node: () => { const f = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'); if (!fs.existsSync(f)) throw new Error('node.exe مش موجود في Program Files'); return f; },
  admin: () => run('net', ['session']).ok,
  open: f => { try { cp.spawn('notepad.exe', [f], { detached: true, stdio: 'ignore' }).unref(); } catch (e) {} },
  /* SYSTEM والمديرين بس: لا البرامج (LOCAL SERVICE) ولا باقي المستخدمين */
  lock: d => need(run('icacls', [d, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'])),
  acl: d => run('icacls', [d]).out,
  locked: t => /SYSTEM:\(OI\)\(CI\)\(F\)/i.test(t) && (t.match(/:\((?:OI|CI|F|M|RX|R|W|I|IO|NP)\)/g) || []).length === 2,
  createTask(node, js, dir) {
    const f = path.join(os.tmpdir(), 'myapps-updater-' + process.pid + '.xml'); fs.writeFileSync(f, Buffer.from('\ufeff' + xml(node, js, dir), 'utf16le'));
    try { need(run('schtasks', ['/Create', '/F', '/TN', TASK, '/XML', f])); } finally { fs.rmSync(f, { force: true }); }
  },
  runTask: () => need(run('schtasks', ['/Run', '/TN', TASK])),
  stopTask: () => { run('schtasks', ['/End', '/TN', TASK]); },
  removeTask: () => { run('schtasks', ['/End', '/TN', TASK]); run('schtasks', ['/Delete', '/F', '/TN', TASK]); },
  taskState: () => run('schtasks', ['/Query', '/TN', TASK, '/FO', 'LIST']).out.split(/\r?\n/).filter(l => l.trim()).join(' | ').slice(0, 300),
  xml,
};
