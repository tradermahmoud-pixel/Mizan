#!/bin/sh
# بيجمع برنامج تركيب باقي البرامج: build.sh <out.zip> <id>=<مسار نسخة git كاملة على الفرع الصح> ...
set -e
OUT=$1; shift; cd "$(dirname "$0")"; T=$(mktemp -d); O=$T/auto-update-programs; mkdir "$O"
cp install.js install.bat autodeploy.js projects.json "$O/"
node - "$@" > "$O/known.json" <<'J'
const cp = require('child_process'), P = require(process.cwd() + '/projects.json'), out = {};
for (const a of process.argv.slice(2)) {
  const i = a.indexOf('='), id = a.slice(0, i), dir = a.slice(i + 1), sub = P.find(p => p.id === id).sub, k = out[id] = {};
  const log = cp.execFileSync('git', ['-C', dir, '-c', 'core.quotepath=off', 'log', '--format=', '--raw', '--no-abbrev', '--no-renames', '-m', '--root', 'HEAD'], { encoding: 'utf8', maxBuffer: 1e9 });
  for (const l of log.split('\n')) { const m = l.match(/^:+\d+ \d+ [0-9a-f]+ ([0-9a-f]{40}) [AM]\t(.*)$/); if (!m) continue; let f = m[2]; if (sub) { if (!f.startsWith(sub + '/')) continue; f = f.slice(sub.length + 1); } (k[f] = k[f] || []).includes(m[1]) || k[f].push(m[1]); }
}
console.log(JSON.stringify(out));
J
cd "$T" && rm -f "$OUT" && zip -qr "$OUT" auto-update-programs && rm -rf "$T"
