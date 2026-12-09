#!/bin/sh
# Portable Windows build: the official Electron zip with the app inside. Usage: windows/build.sh OUTDIR
set -e
cd "$(dirname "$0")/.."
out=$(mkdir -p "${1:?output folder}" && cd "$1" && pwd)
ver=44.11.2
zip="electron-v$ver-win32-x64.zip"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/jcode-win/$ver"
mkdir -p "$cache"
base="https://github.com/electron/electron/releases/download/v$ver"
[ -f "$cache/$zip" ] || { curl -fL -o "$cache/$zip.part" "$base/$zip" && mv "$cache/$zip.part" "$cache/$zip"; }
curl -fsSL -o "$cache/SHASUMS256.txt" "$base/SHASUMS256.txt"
(cd "$cache" && grep " \*$zip\$" SHASUMS256.txt | sha256sum -c -)
app="$out/JCode-win"
[ ! -e "$app" ] || { echo "$app уже существует" >&2; exit 1; }
mkdir "$app"
unzip -q "$cache/$zip" -d "$app"
mv "$app/electron.exe" "$app/JCode.exe"
mkdir "$app/resources/app"
cp package.json main.js preload.js actions-win.js voice.py index.html style.css popup.js renderer.js arc.png vpn.js opencode.js ollama.js uitool.js "$app/resources/app/"
cp -r vendor "$app/resources/app/"
sed 's/$/\r/' windows/voice-setup.bat > "$app/voice-setup.bat"
cp windows/setup_voice.py "$app/"
rm -f "$app/resources/default_app.asar"
(cd "$out" && rm -f JCode-win.zip && zip -qr JCode-win.zip JCode-win)
ls -la "$out/JCode-win.zip" "$app/JCode.exe"
