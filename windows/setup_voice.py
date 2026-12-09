"""Builds ~/.local/share/jcode (venv and models) the way install.sh does on Linux. Safe to run again."""
import array, io, os, shutil, subprocess, sys, urllib.request, wave, zipfile

ROOT = os.path.join(os.path.expanduser("~"), ".local", "share", "jcode")
VENV, MODELS = os.path.join(ROOT, "venv"), os.path.join(ROOT, "models")
PYTHON = os.path.join(VENV, "Scripts" if os.name == "nt" else "bin", "python.exe" if os.name == "nt" else "python")
HF = "https://huggingface.co"
GPU = bool(shutil.which("nvidia-smi"))


def get(url, path):
    if os.path.exists(path):
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    print("скачиваю", os.path.basename(path), flush=True)
    urllib.request.urlretrieve(url, path + ".part")
    os.replace(path + ".part", path)


if not os.path.exists(PYTHON):
    subprocess.check_call(["uv", "venv", "-p", "3.12", VENV])
packages = ["vosk", "faster-whisper", "piper-tts", "num2words", "numpy", "sounddevice"]
if GPU:
    packages += ["nvidia-cublas-cu12", "nvidia-cudnn-cu12"]
subprocess.check_call(["uv", "pip", "install", "-p", PYTHON, *packages])

vosk = "vosk-model-small-ru-0.22"
if not os.path.isdir(os.path.join(MODELS, vosk)):
    print("скачиваю", vosk, flush=True)
    with urllib.request.urlopen(f"https://alphacephei.com/vosk/models/{vosk}.zip") as r:
        zipfile.ZipFile(io.BytesIO(r.read())).extractall(MODELS)
for f in ("ru_RU-dmitri-medium.onnx", "ru_RU-dmitri-medium.onnx.json"):
    get(f"{HF}/rhasspy/piper-voices/resolve/main/ru/ru_RU/dmitri/medium/{f}", os.path.join(MODELS, f))
for f in ("config.json", "tokenizer.json", "vocabulary.txt", "model.bin"):
    get(f"{HF}/Systran/faster-whisper-small/resolve/main/{f}", os.path.join(MODELS, "whisper-small", f))
if GPU:  # the better recognizer, about 1.6 GB
    for f in ("config.json", "preprocessor_config.json", "tokenizer.json", "vocabulary.json", "model.bin"):
        get(f"{HF}/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/main/{f}", os.path.join(MODELS, "whisper-turbo", f))

def film_reference(path):
    """A few lines of the Russian dub, the sample the voice is cloned from (what install.sh does with ffmpeg)."""
    if os.path.exists(path):
        return
    out = array.array("h")
    for name in ("ok3", "not_found", "stupid", "game_mode", "run"):
        url = f"https://raw.githubusercontent.com/Priler/jarvis/master/resources/sound/voices/jarvis-og/ru/{name}.wav"
        with urllib.request.urlopen(url) as r, wave.open(io.BytesIO(r.read())) as w:
            assert w.getsampwidth() == 2, "ожидался 16-битный звук"
            rate, channels, samples = w.getframerate(), w.getnchannels(), array.array("h", w.readframes(w.getnframes()))
        mono = [sum(samples[i:i + channels]) / channels for i in range(0, len(samples), channels)]
        for n in range(int(len(mono) * 24000 / rate)):  # the clips come in different rates
            at = n * rate / 24000
            i = int(at)
            j = min(i + 1, len(mono) - 1)
            out.append(int(mono[i] + (mono[j] - mono[i]) * (at - i)))
        out.extend([0] * 4800)
    with wave.open(path + ".part", "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(24000)
        w.writeframes(out.tobytes())
    os.replace(path + ".part", path)


def gpu_memory():
    try:
        return int(subprocess.check_output(["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"], text=True).split()[0])
    except Exception:
        return 0


# the film-dub voice (XTTS-v2): only worth it on an NVIDIA card with some memory
if gpu_memory() >= 3500:
    print("ставлю голос из фильма (XTTS-v2), это около 5 ГБ", flush=True)
    # torch 2.8 reads audio without a separate FFmpeg, newer ones do not on Windows
    subprocess.check_call(["uv", "pip", "install", "-p", PYTHON, "torch==2.8.0", "torchaudio==2.8.0",
                           "--index-url", "https://download.pytorch.org/whl/cu128"])
    subprocess.check_call(["uv", "pip", "install", "-p", PYTHON, "coqui-tts", "transformers<5", "soundfile", "six", "torch==2.8.0", "torchaudio==2.8.0",
                           "--extra-index-url", "https://download.pytorch.org/whl/cu128", "--index-strategy", "unsafe-best-match"])
    for f in ("config.json", "vocab.json", "model.pth"):
        get(f"{HF}/coqui/XTTS-v2/resolve/main/{f}", os.path.join(MODELS, "xtts", f))
    film_reference(os.path.join(MODELS, "jarvis_ref.wav"))
else:
    print("нет видеокарты NVIDIA от 4 ГБ: голос из фильма пропущен, будет обычный (Piper)")
print("голосовой модуль установлен в", ROOT)
