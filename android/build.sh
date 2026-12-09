#!/bin/sh
# Packs the interface and the bridge into the APK, then builds it. Usage: ./build.sh [Release|Debug]
set -e
cd "$(dirname "$0")"
mkdir -p app/src/main/assets
tar czf app/src/main/assets/payload.tgz -C .. main.js index.html style.css popup.js renderer.js vpn.js opencode.js ollama.js uitool.js vendor bridge
# on-device speech (sherpa-onnx, arm64): fetched once, not kept in the repository
libs=app/src/main/jniLibs/arm64-v8a
if [ ! -f "$libs/libsherpa-onnx-jni.so" ]; then
  cache="${XDG_CACHE_HOME:-$HOME/.cache}/jcode-android"; mkdir -p "$cache" "$libs"
  tar="$cache/sherpa-onnx-v2.0.4-android.tar.bz2"
  [ -f "$tar" ] || { curl -fL -o "$tar.part" https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-android.tar.bz2 && mv "$tar.part" "$tar"; }
  tmp=$(mktemp -d); tar xjf "$tar" -C "$tmp" ./jniLibs/arm64-v8a
  cp "$tmp/jniLibs/arm64-v8a/"*.so "$libs/"; rm -r "$tmp"
fi
# a full JDK 25 (the system Java is runtime-only on some installs)
export JAVA_HOME="${JAVA_HOME:-$(ls -d "$HOME"/.gradle/jdks/eclipse_adoptium-25*/ 2>/dev/null | head -1)}"
[ -x "$JAVA_HOME/bin/javac" ] || unset JAVA_HOME
./gradlew -q ":app:assemble${1:-Release}"
