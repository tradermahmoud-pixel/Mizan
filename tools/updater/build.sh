#!/bin/sh
# بيجمع أداة تركيب برنامج التحديث المنفصل: build.sh <out.zip>
set -e
OUT=$1; cd "$(dirname "$0")"; T=$(mktemp -d); O=$T/myapps-updater; mkdir "$O"
cp updater.js install.js win.js known.json install.bat "$O/"
cd "$T" && rm -f "$OUT" && zip -qr "$OUT" myapps-updater && rm -rf "$T"
