#!/bin/sh
# Собирает переносимый JCode для Linux: AppImage + tar.gz с Electron внутри.
# Результат: JCode-dist/linux/  (системный electron не требуется)
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

echo "→ собираю JCode под Linux (AppImage + tar.gz)…"
npx --yes electron-builder@latest --config linux/electron-builder.yml --linux AppImage tar.gz

echo
echo "Готово: $root/JCode-dist/linux"
echo "AppImage запускается на любом glibc-дистрибутиве без установки."
