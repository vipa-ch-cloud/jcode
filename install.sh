#!/bin/sh
# Installs the icon, the menu entry (Development) and the autostart entry.
set -e
dir=$(cd "$(dirname "$0")" && pwd)
data="$HOME/.local/share"
mkdir -p "$data/icons/hicolor/scalable/apps" "$data/applications" "$HOME/.config/autostart"
cp "$dir/arc.svg" "$data/icons/hicolor/scalable/apps/jcode.svg"
cat > "$data/applications/jcode.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=JCode
Comment=Claude Code in a holographic shell
Exec=electron "$dir" --ozone-platform=x11
Icon=jcode
Categories=Development;
StartupWMClass=jcode
Terminal=false
EOF
sed 's/^Exec=.*/& --hidden/' "$data/applications/jcode.desktop" > "$HOME/.config/autostart/jcode.desktop"

# voice: wake word (vosk), dictation (faster-whisper), speech (piper); all local
voice="$data/jcode"
if [ ! -x "$voice/venv/bin/python" ] && command -v uv >/dev/null; then
  uv venv -p 3.12 "$voice/venv"
  uv pip install -p "$voice/venv/bin/python" vosk faster-whisper piper-tts coqui-tts "transformers<5" torch torchaudio torchcodec six
fi
mkdir -p "$voice/models" && cd "$voice/models"
[ -d vosk-model-small-ru-0.22 ] || { curl -fLO https://alphacephei.com/vosk/models/vosk-model-small-ru-0.22.zip && unzip -q vosk-model-small-ru-0.22.zip && rm vosk-model-small-ru-0.22.zip; }
base=https://huggingface.co/rhasspy/piper-voices/resolve/main/ru/ru_RU/dmitri/medium
for f in ru_RU-dmitri-medium.onnx ru_RU-dmitri-medium.onnx.json; do [ -f "$f" ] || curl -fLO "$base/$f"; done
mkdir -p whisper-small
for f in config.json tokenizer.json vocabulary.txt model.bin; do
  [ -f "whisper-small/$f" ] || { curl -fL -C - -o "whisper-small/$f.part" "https://huggingface.co/Systran/faster-whisper-small/resolve/main/$f" && mv "whisper-small/$f.part" "whisper-small/$f"; }
done
# better recognition on an NVIDIA GPU: Whisper large-v3-turbo (~1.6 GB); small on the CPU is the fallback
if command -v nvidia-smi >/dev/null; then
  mkdir -p whisper-turbo
  for f in config.json preprocessor_config.json tokenizer.json vocabulary.json model.bin; do
    [ -f "whisper-turbo/$f" ] || { curl -fL -C - -o "whisper-turbo/$f.part" "https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/main/$f" && mv "whisper-turbo/$f.part" "whisper-turbo/$f"; }
  done
  [ -d "$voice/cu12" ] || ! command -v uv >/dev/null || uv pip install --target "$voice/cu12" --no-deps -p "$voice/venv/bin/python" nvidia-cublas-cu12
fi
# cloned film-dub voice (XTTS-v2, ~1.9 GB, needs an NVIDIA GPU; piper is the fallback)
mkdir -p xtts
for f in config.json vocab.json model.pth; do
  [ -f "xtts/$f" ] || { curl -fL -C - -o "xtts/$f.part" "https://huggingface.co/coqui/XTTS-v2/resolve/main/$f" && mv "xtts/$f.part" "xtts/$f"; }
done
if [ ! -f jarvis_ref.wav ] && command -v ffmpeg >/dev/null; then
  tmp=$(mktemp -d); set --; graph=""; join=""; i=0
  for f in ok3 not_found stupid game_mode run; do
    curl -fL -o "$tmp/$f.wav" "https://raw.githubusercontent.com/Priler/jarvis/master/resources/sound/voices/jarvis-og/ru/$f.wav"
    set -- "$@" -i "$tmp/$f.wav"; join="$join[a$i]"
    graph="$graph[$i:a]aformat=channel_layouts=mono,silenceremove=start_periods=1:start_threshold=-45dB,apad=pad_dur=0.2[a$i];"
    i=$((i+1))
  done
  ffmpeg -v error "$@" -filter_complex "$graph${join}concat=n=$i:v=0:a=1,loudnorm=I=-18:TP=-2[o]" -map "[o]" -ar 24000 jarvis_ref.wav
  rm -r "$tmp"
fi
command -v kbuildsycoca6 >/dev/null && kbuildsycoca6 >/dev/null 2>&1 || true
