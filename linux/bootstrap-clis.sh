#!/bin/sh
# Ставит Claude Code и OpenCode в личный префикс JCode (без root/админа).
# Потом JCode находит их в ~/.local/share/jcode/bin.
set -e
prefix="$HOME/.local/share/jcode/npm"
bin="$HOME/.local/share/jcode/bin"
mkdir -p "$prefix" "$bin"

command -v npm >/dev/null || { echo "Нет npm. Нужен Node.js (nodejs + npm)." >&2; exit 1; }

npm install -g --prefix "$prefix" @anthropic-ai/claude-code opencode-ai
ln -sf "$prefix/bin/claude"   "$bin/claude"
ln -sf "$prefix/bin/opencode" "$bin/opencode"

echo "OK: $bin/claude и $bin/opencode"
echo "Войдите:  claude   и/или   opencode auth login"
