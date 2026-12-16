#!/bin/sh
# بيجمع برنامج التركيب في zip واحد: build.sh <out.zip>
# known.json = بصمات كل نسخ الملفات اللي كانت على main (عشان نعرف لو ملف متعدّل على الجهاز) — محتاج تاريخ git كامل
set -e
cd "$(dirname "$0")/../.."; R=$PWD; T=$(mktemp -d); O=$T/mizan-auto-update; mkdir "$O"
cp tools/m1/install.js tools/m1/install.bat deploy.js "$O/"
git log --format= --raw --no-abbrev --no-renames -m --root "${REF:-HEAD}" | node -e '
const k={};for(const l of require("fs").readFileSync(0,"utf8").split("\n")){const m=l.match(/^:\d+ \d+ [0-9a-f]+ ([0-9a-f]{40}) [AM]\t(.*)$/);if(m)(k[m[2]]=k[m[2]]||new Set()).add(m[1])}
console.log(JSON.stringify(Object.fromEntries(Object.entries(k).map(([p,s])=>[p,[...s]]))))' > "$O/known.json"
cd "$T" && rm -f "$1" && zip -qr "$1" mizan-auto-update && rm -rf "$T"
