"""JCode voice sidecar. JSON lines: stdin {cmd: wake|listen|cancel|say|hush|engine}, stdout {ev: ready|wake|listening|processing|final|idle|error}."""
import ctypes, json, os, queue, re, subprocess, sys, tempfile, textwrap, threading, time, wave
from array import array
from collections import deque
from difflib import SequenceMatcher

import numpy as np
from faster_whisper import WhisperModel
from num2words import num2words
from piper import PiperVoice
from vosk import KaldiRecognizer, Model, SetLogLevel

MODELS = sys.argv[1]
# Windows has no PipeWire tools: PortAudio (sounddevice) both records and plays there
PORTAUDIO = sys.platform == "win32" or bool(os.environ.get("JCODE_PORTAUDIO"))
if PORTAUDIO:
    import sounddevice
for stream in (sys.stdin, sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8", errors="replace")  # a Windows pipe defaults to the ANSI code page
RATE, CHUNK = 16000, 4000  # 0.125 s of s16le mono


def emit(ev, **kw):
    print(json.dumps({"ev": ev, **kw}, ensure_ascii=False), flush=True)


commands, speech = queue.Queue(), queue.Queue()
player, speaking, quiet_until, epoch = None, False, 0.0, 0
engine = "piper" if os.environ.get("JCODE_TTS") == "piper" else "xtts"  # piper: even tone, rougher diction


def stdin_loop():
    global engine
    for line in sys.stdin:
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if msg.get("cmd") == "say" and msg.get("text"):
            speech.put(msg["text"])
        elif msg.get("cmd") == "engine":
            engine = "piper" if msg.get("name") == "piper" else "xtts"
        elif msg.get("cmd") == "hush":
            hush()
        else:
            commands.put(msg)
    os._exit(0)  # the app is gone


def hush():
    global epoch
    epoch += 1
    while not speech.empty():
        speech.get_nowait()
    if player and player.poll() is None:
        player.kill()


XTTS_PARAMS = dict(temperature=0.3, top_k=30, top_p=0.8, repetition_penalty=5.0)


def load_xtts():
    """Cloned film-dub voice (XTTS-v2 on the GPU). Returns text -> (pcm16 bytes, rate)."""
    import torch
    from TTS.tts.configs.xtts_config import XttsConfig
    from TTS.tts.models.xtts import Xtts

    path = os.path.join(MODELS, "xtts")
    config = XttsConfig()
    config.load_json(os.path.join(path, "config.json"))
    model = Xtts.init_from_config(config)
    model.load_checkpoint(config, checkpoint_dir=path, eval=True)
    model.cuda()
    # Use the whole reference (the default conditions on its first 6 s only).
    latents, embedding = model.get_conditioning_latents(
        audio_path=[os.path.join(MODELS, "jarvis_ref.wav")], gpt_cond_len=12, gpt_cond_chunk_len=4, sound_norm_refs=True)

    def synth(text):
        limit, best = (len(text) * 0.085 + 1.5) * 24000, None
        # On short lines XTTS sometimes babbles on; an overlong take gives itself away, so draw again.
        for seed in (7, 11, 23):  # fixed seeds: the tone stops drifting between sentences
            torch.manual_seed(seed)
            wav = np.asarray(model.inference(text, "ru", latents, embedding, **XTTS_PARAMS)["wav"])
            if best is None or len(wav) < len(best):
                best = wav
            if len(wav) <= limit:
                break
        return (np.clip(best, -1, 1) * 32767).astype(np.int16).tobytes(), 24000

    synth("Готов, сэр")  # warm up, and fail here rather than mid-reply
    return synth


def load_piper():
    voice = PiperVoice.load(os.path.join(MODELS, "ru_RU-dmitri-medium.onnx"))

    def synth(text):
        return b"".join(c.audio_int16_bytes for c in voice.synthesize(text)), voice.config.sample_rate

    return synth


LATIN = {"jarvis": "Джарвис", "claude": "Клод", "code": "код", "jcode": "Джей код", "github": "гитхаб", "linux": "линукс",
         "python": "пайтон", "arch": "арч", "kde": "ка дэ э", "api": "а пи ай", "ui": "ю ай", "gpu": "джи пи ю",
         "ok": "окей", "wayland": "вэйленд", "plasma": "плазма", "electron": "электрон", "npm": "эн пи эм"}
DIGRAPHS = {"sh": "ш", "ch": "ч", "th": "т", "ph": "ф", "oo": "у", "ee": "и", "ck": "к", "zh": "ж", "ya": "я", "yu": "ю"}
LETTERS = dict(zip("abcdefghijklmnopqrstuvwxyz",
                   "а б к д е ф г х и дж к л м н о п к р с т у в в кс и з".split()))


def transliterate(match):
    word = match.group(0).lower()
    if word in LATIN:
        return LATIN[word]
    return re.sub("|".join(DIGRAPHS) + "|[a-z]", lambda m: DIGRAPHS.get(m[0]) or LETTERS[m[0]], word)


def number(match):
    try:
        raw = match.group(0).replace(",", ".")
        return num2words(float(raw) if "." in raw else int(raw), lang="ru")
    except Exception:
        return match.group(0)


def normalize(text):
    """XTTS garbles anything that is not plain Russian prose."""
    text = re.sub(r"https?://\S+", "ссылка", text)
    text = re.sub(r"(?<!\w)~?(?:/[\w.\-]+){2,}/?", "файл", text)
    text = text.replace("%", " процентов").replace("№", "номер ").replace("&", " и ")
    text = re.sub(r"\d+(?:[.,]\d+)?", number, text)
    text = re.sub(r"[A-Za-z]+", transliterate, text)
    text = re.sub(r"[«»\"'`*_#|<>\[\]{}()=+^\\/~@$]+", " ", text)
    return re.sub(r"[ \t]+", " ", text).strip()


def sentences(text, limit=170):  # XTTS truncates Russian beyond ~180 characters
    chunk = ""
    for part in re.split(r"(?<=[.!?…;:])\s+|\n+", normalize(text)):
        for piece in textwrap.wrap(part, limit):
            if not re.search(r"\w", piece):
                continue
            if chunk and len(chunk) + len(piece) + 2 > limit:
                yield chunk.rstrip(" .;:")  # XTTS tends to babble on a trailing period
                chunk = ""
            # short fragments are merged: on their own they come out in a random tone
            chunk = f"{chunk.rstrip(' .;:')}{'.' if chunk[-1:] not in '!?…' else ''} {piece}" if chunk else piece
    if chunk:
        yield chunk.rstrip(" .;:")


class Clip:
    """What speak_loop needs from a player process, over sounddevice."""

    def __init__(self, samples, rate):
        sounddevice.play(samples, rate)
        self.end = time.monotonic() + len(samples) / rate + 0.1

    def poll(self):
        return None if time.monotonic() < self.end else 0

    def wait(self):
        time.sleep(max(0.0, self.end - time.monotonic()))

    def kill(self):
        self.end = 0
        sounddevice.stop()


def play(pcm, rate, lead):
    if PORTAUDIO:
        pad = lambda seconds: np.zeros(int(rate * seconds), np.int16)
        return Clip(np.concatenate([pad(lead), np.frombuffer(pcm, np.int16), pad(0.25)]), rate), None
    f = tempfile.NamedTemporaryFile(suffix=".wav")
    with wave.open(f.name, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        # silence on both sides: the audio sink wakes up late and the player drops the tail
        w.writeframes(bytes(int(rate * lead) * 2) + pcm + bytes(int(rate * 0.25) * 2))
    return subprocess.Popen(["pw-play", f.name]), f


def speak_loop():
    """A reply arrives sentence by sentence: the next one is synthesized while the previous one is still playing."""
    global player, speaking, quiet_until
    xtts = fallback = current = None
    if engine == "xtts":
        try:
            xtts = load_xtts()
        except Exception as e:
            print("tts: xtts unavailable, using piper:", e, file=sys.stderr)
            xtts = False
    while True:
        try:
            text = speech.get(timeout=0.05)
        except queue.Empty:
            if current and current[0].poll() is not None:
                current, speaking, quiet_until = None, False, time.monotonic() + 0.4
            continue
        mine = epoch
        while not speech.empty():  # what piled up meanwhile is read in one breath
            text += " " + speech.get()
        try:
            for piece in sentences(text):
                if mine != epoch:
                    break
                audio = None
                if engine == "xtts" and xtts is not False:
                    try:
                        xtts = xtts or load_xtts()
                        audio = xtts(piece)
                    except Exception as e:
                        print("tts:", e, file=sys.stderr)
                if audio is None:
                    fallback = fallback or load_piper()
                    audio = fallback(piece)
                lead = 0.25
                if current:
                    lead = 0.05 if current[0].poll() is None else lead
                    current[0].wait()
                if mine != epoch:
                    break
                speaking = True
                current = play(*audio, lead)
                player = current[0]
        except Exception as e:
            print("tts:", e, file=sys.stderr)


def level(data):
    samples = array("h", data)
    return (sum(s * s for s in samples) / max(len(samples), 1)) ** 0.5


LISTEN = True  # voice input (wake word + dictation); False also needs #wake and #mic hidden in index.html


def find_name(text):
    """Span of the word that is the name. whisper-small spells it loosely (Джавис, Жарвис, Jarvis), so match by similarity."""
    for m in re.finditer(r"[A-Za-zА-Яа-яЁё]+", text):
        word = m[0].lower().replace("ё", "е")
        if word.startswith(("дж", "ж", "дар", "дер", "j")) and max(
                SequenceMatcher(None, word, name).ratio() for name in ("джарвис", "jarvis")) >= 0.72 and word[-1] in "сзьs":
            return m


# Words that sound alike. Without them the grammar has nowhere to put similar speech except the name.
DECOYS = ["жар", "жарко", "жарить", "сервис", "нервы", "джаз", "джинсы", "дарвин", "дерево", "дверь", "две", "вас", "раз",
          "харрис", "карниз", "парис", "артист", "чарли", "давай", "дальше", "сейчас", "здесь", "жаль", "держись"]


# shows Whisper the vocabulary to expect
PROMPT = ("Голосовые команды компьютеру. Выключи компьютер. Перезагрузи компьютер. Poweroff. Reboot. "
          "Открой телеграм. Сделай скриншот. Запусти субагента.")


def load_whisper():
    """large-v3-turbo on the GPU hears far better (English words included); small on the CPU is the fallback."""
    turbo = os.path.join(MODELS, "whisper-turbo")
    if os.path.exists(os.path.join(turbo, "model.bin")):
        try:
            # CTranslate2 wants CUDA 12 cuBLAS, torch ships 13: keep it apart and load it by hand
            if sys.platform == "win32":  # the cuBLAS and cuDNN packages keep their DLLs inside site-packages
                import glob, sysconfig
                for dlls in glob.glob(os.path.join(sysconfig.get_paths()["purelib"], "nvidia", "*", "bin")):
                    os.add_dll_directory(dlls)
                    os.environ["PATH"] = dlls + os.pathsep + os.environ["PATH"]
            lib = os.path.join(os.path.dirname(os.path.abspath(MODELS)), "cu12/nvidia/cublas/lib")
            for name in ("libcublasLt.so.12", "libcublas.so.12"):
                if os.path.exists(os.path.join(lib, name)):
                    ctypes.CDLL(os.path.join(lib, name), mode=ctypes.RTLD_GLOBAL)
            model = WhisperModel(turbo, device="cuda", compute_type="int8_float16")
            list(model.transcribe(np.zeros(RATE, np.float32), language="ru")[0])  # missing CUDA libraries show up only here
            print("stt: whisper turbo on cuda", file=sys.stderr)
            return model
        except Exception as e:
            print("stt: gpu unavailable, using small on cpu:", e, file=sys.stderr)
    return WhisperModel(os.path.join(MODELS, "whisper-small"), device="cpu", compute_type="int8", cpu_threads=8)


class Ear:
    """Wake word and dictation. vosk only nominates a candidate; whisper has to hear the name before anything happens."""

    def __init__(self):
        self.vosk = Model(os.path.join(MODELS, "vosk-model-small-ru-0.22"))
        self.whisper = load_whisper()
        self.wake, self.noise = True, 200.0
        self.preroll = deque(maxlen=20)  # 2.5 s
        self.take = None  # recording state while listening to a command
        self.reset()

    def reset(self):
        self.rec = KaldiRecognizer(self.vosk, RATE, json.dumps(["джарвис", *DECOYS, "[unk]"], ensure_ascii=False))

    def transcribe(self, audio, **kw):
        pcm = np.frombuffer(b"".join(audio), np.int16).astype(np.float32) / 32768
        segments, _ = self.whisper.transcribe(pcm, language="ru", vad_filter=True, condition_on_previous_text=False, **kw)
        return " ".join(s.text.strip() for s in segments if s.no_speech_prob < 0.6).strip()

    def begin(self, audio, woken):
        self.take = {"woken": woken, "audio": audio, "t": 0.0, "voiced": 0.0, "silence": 0.0}
        self.reset()
        emit("listening")

    def listen(self):
        self.preroll.clear()
        self.begin([], False)

    def cancel(self):
        self.take, self.check = None, None
        emit("idle")

    check = None  # chunks still to collect before verifying a candidate

    def feed(self, data):
        rms, step = level(data), len(data) / 2 / RATE
        if self.take is None:
            self.preroll.append(data)
            if not self.wake:
                self.check = None
                return
            if self.check is None:
                if self.rec.AcceptWaveform(data):
                    heard = json.loads(self.rec.Result()).get("text", "")
                else:
                    heard = json.loads(self.rec.PartialResult()).get("partial", "")
                if "джарвис" in heard.split():
                    self.check = 6  # 0.75 s more, so that whisper gets the whole word
                else:
                    self.noise = min(self.noise * 0.95 + rms * 0.05, 1500.0)
                return
            self.check -= 1
            if self.check > 0:
                return
            self.check = None
            audio = list(self.preroll)
            text = self.transcribe(audio, beam_size=3, hotwords="Джарвис")  # a mild bias; vosk has already filtered with decoys
            self.reset()
            if not find_name(text):
                print("wake rejected:", text, file=sys.stderr)
                self.preroll.clear()
                return
            emit("wake")
            self.begin(audio, True)  # keeps "Джарвис, сделай X" said in one breath
            return
        take = self.take
        take["audio"].append(data)
        take["t"] += step
        if rms > max(self.noise * 2.5, 350):
            take["voiced"] += step
            take["silence"] = 0.0
        else:
            take["silence"] += step
        done = take["voiced"] > 0.3 and take["silence"] > 0.9 or take["t"] > 25
        # nothing (more) was said; after a wake the whole command may already sit in the preroll
        if not done and not (take["voiced"] <= 0.3 and take["t"] > (4 if take["woken"] else 6)):
            return
        self.take = None
        self.preroll.clear()
        if take["voiced"] <= 0.3 and not take["woken"]:
            return emit("idle")
        emit("processing")
        text = self.transcribe(take["audio"], beam_size=5, initial_prompt=PROMPT,
                               **({"hotwords": "Джарвис"} if take["woken"] else {}))
        name = find_name(text[:70])
        if take["woken"] and not name and len(text.split()) < 3:  # a stray word is not a command
            return emit("idle")
        if name:
            text = text[name.end():].lstrip(" ,.!?—-")
        emit("final", text=text[0].upper() + text[1:], woken=take["woken"]) if text else emit("idle")


def microphone():
    """Returns a function giving the next 0.125 s of 16 kHz mono s16le, or nothing once the microphone is gone."""
    if PORTAUDIO:
        stream = sounddevice.RawInputStream(samplerate=RATE, channels=1, dtype="int16", blocksize=CHUNK // 2)
        stream.start()
        return lambda: bytes(stream.read(CHUNK // 2)[0])
    mic = subprocess.Popen(["parecord", "--raw", "--format=s16le", f"--rate={RATE}", "--channels=1",
                            "--latency-msec=60", "--client-name=JCode"], stdout=subprocess.PIPE)
    return lambda: mic.stdout.read(CHUNK)


def main():
    SetLogLevel(-1)
    threading.Thread(target=stdin_loop, daemon=True).start()
    speaker = threading.Thread(target=speak_loop, daemon=True)
    speaker.start()
    if not LISTEN:  # speech only: the mic is never opened, STT models stay unloaded
        emit("ready")
        return speaker.join()
    ear = Ear()
    read = microphone()
    emit("ready")

    while True:
        data = read()
        if not data:
            return emit("error", text="микрофон недоступен")
        start = False
        while not commands.empty():
            msg = commands.get()
            cmd = msg.get("cmd")
            if cmd == "wake":
                ear.wake = bool(msg.get("on"))
            elif cmd == "listen" and ear.take is None:
                hush()
                start = True
            elif cmd == "cancel":
                ear.cancel()
        if start:
            ear.listen()
        elif speaking or time.monotonic() < quiet_until:
            ear.preroll.clear()
            ear.check = None
            if ear.take is None:
                continue
        ear.feed(data)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        emit("error", text=str(e))
        sys.exit(1)
