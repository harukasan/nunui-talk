#!/usr/bin/env python3
"""Makes synthetic samples of a wake word (WORDS: 「はい、ぬぬい」, 「Okay ぬぬい」,
both as "nunui", or 「ぬぬい、きいて」, chosen with --word) and of words that sound like it, as 16kHz mono 16-bit WAV files, for train.py.

Five engines, all optional:

  piper   piper-sample-generator with its English multi-speaker model (904
          LibriTTS speakers). It cannot speak Japanese, so the word is spelled
          the English way (WORDS); many voices matter more than accent.
  voicevox
          A VOICEVOX engine running on this machine (http://127.0.0.1:50021),
          with every style it has, at random speed, pitch and intonation.
          Check the terms of each voice before you use its samples.
  say     The Japanese voices of macOS (`say -v '?' | grep ja_JP`), at random
          speeds. Only a few voices, but they say the word the Japanese way.
  openai  OpenAI's speech API (OPENAI_API_KEY), with every built-in voice,
          told to say the word in different ways, and sped up with ffmpeg
          to the speed of a person calling. Natural Japanese, at a small cost
          (about 1000 samples for less than a dollar).
  gemini  Gemini's speech API (GEMINI_API_KEY), the same way, with its
          prebuilt voices and the Japanese voices of its voice library.

Usage:
  python make_samples.py piper --word okay_nunui --count 2000 --generator ../piper-sample-generator
  python make_samples.py voicevox --word okay_nunui --count 1000

Writes samples/<word>/positive/<engine>/*.wav and samples/<word>/negative/<engine>/*.wav.
Recordings of real people (see README.md) go in samples/<word>/positive/recorded/.
"""
import argparse
import json
import random
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import wave
from pathlib import Path

# Each word, as each engine should say it, and what is said often around the
# nui and sounds close to it: the model should not wake on those. The piper
# model speaks English only, so its texts are English spellings of the sounds:
# listen to a few with --count 3 and keep the ones that sound right.
WORDS = {
    "hai_nunui": {
        "spellings": ["hi, noo noo ee", "high noonooey", "hai, nu nu ee", "hi noo-noo-ee"],
        "voicevox": ["はい、ぬぬい", "はい、ぬぬい。", "はいっ、ぬぬい", "はーい、ぬぬい"],
        "negative_spellings": ["hi", "high nooey", "nooey", "hi, nui gurumi", "kawaii", "nai nai", "noo noo"],
        "negative_voicevox": [
            "はい", "はいはい", "ぬいぐるみ", "ぬるい", "かわいい", "ないない", "はい、ぬいぐるみ",
            "はい、どうぞ", "ぬぬ", "はい、いいよ", "ねえ、ぬい", "まいにち", "たいへん", "はい、ぬるい",
        ],
    },
    "okay_nunui": {
        "spellings": ["okay, noo noo ee", "okay noonooey", "OK, nu nu ee", "okay noo-noo-ee", "okay, nunui"],
        "voicevox": ["オーケー、ぬぬい", "オーケー、ぬぬい。", "オッケー、ぬぬい", "オーケーぬぬい", "おけ、ぬぬい"],
        "negative_spellings": [
            "okay", "okay nabu", "okay google", "okay, nooey", "OK, nui gurumi", "okay, no no",
            "OK sure", "hey, noo noo ee", "only you", "okay, new knee",
        ],
        "negative_voicevox": [
            "オーケー", "オッケー", "オーケー、グーグル", "ぬいぐるみ", "オーケー、ぬいぐるみ", "ねえ、ぬい",
            "ぬるい", "おけい", "けっこう", "オーケー、いいよ", "ぬぬ", "おいしい", "はい、ぬぬい", "おうけい",
        ],
    },
    # The name first and an uncommon word after it: nothing people say all
    # day (「オーケー」, 「はい」) at the start, and six sounds, so that a word
    # one sound away from 「ぬぬい」 is one sound of six.
    "nunui_kiite": {
        "spellings": ["noo noo ee, key tay", "noonooey kee-tay"],
        "voicevox": ["ぬぬい、きいて", "ぬぬいきいて", "ぬぬい、聞いて", "ぬぬい、きいて！", "ぬぬい。きいて", "ぬぬい、きいてー"],
        "negative_spellings": ["noo noo ee", "key tay", "hey, key tay"],
        "negative_voicevox": [
            "ぬぬい", "きいて", "ぬいぐるみ", "ぬるい", "きいてきいて", "オーケー、ぬぬい", "はい、ぬぬい",
            "ねえ、きいて", "ちょっときいて", "ねえねえ、きいて", "ママ、きいて", "みんな、きいて", "はい、きいて",
            "おねがい、きいて", "すごい、きいて", "いたい、きいて", "かわいい、きいて", "ラジオ、きいて", "おんがく、きいて",
            "ぬるい、きいて", "ぬのい、きいて", "ぬくい、きいて", "むぬい、きいて", "ぬい、きいて", "ぬぬ、きいて",
            "ゆるい、きいて", "ふるい、きいて", "ぬいぐるみ、きいて",
            "ぬぬい、きて", "ぬぬい、きいた", "ぬぬい、みて", "ぬぬい、おいで", "ぬぬい、あのね", "ぬぬい、きいろ",
            "ぬぬい、ついて", "ぬぬい、ひいて", "ぬぬい、きって", "ぬぬい、おきて", "ぬぬい、まって", "ぬぬい、いいね",
            "ぬぬい、きれい", "ぬぬい、きらい",
        ],
        # 「ねえねえ」 sounds like 「ぬぬい」 (n and a vowel, twice): the model
        # went on waking on it after it had learnt to hear the first half.
        "close": ["ねえねえ、きいて", "ねえ、きいて", "ねえねえきいて", "ねえきいて", "ねえねえ、聞いて", "ねぇねぇ、きいて",
                  "ねーねー、きいて", "ねえねえ"],
        # Other things said before 「きいて」: a model taught 「ねえねえ」 and
        # 「ねえ」 alone went on waking on these, 「おねがい、きいて」 most of
        # all (it is there three ways, to be a third of the clips).
        "ending": ["おねがい、きいて", "おねがいきいて", "おねがい、聞いて", "おねがいだから、きいて", "ねえ、おねがい、きいて",
                   "おねがい、きいて", "おねがいきいて", "おねがい、聞いて",
                   "ちょっと、きいて", "ちょっときいて", "ママ、きいて", "パパ、きいて", "みんな、きいて", "あのね、きいて",
                   "まって、きいて", "ほら、きいて", "いいから、きいて", "ちゃんと、きいて", "これ、きいて", "いま、きいて",
                   "よく、きいて", "せんせい、きいて", "おねえちゃん、きいて", "おにいちゃん、きいて", "もういっかい、きいて",
                   "はなし、きいて", "うた、きいて", "おねがい"],
        # What speech recognition made of recordings of the word from the
        # device's microphone: things people say that sound like it. Those
        # that were the name a little off (「ぬぬ、きいて」) are left out, not
        # to teach the model to turn down the word said carelessly.
        "heard": ["胸に効いて", "胸、聞いて", "抜いていて", "寝ていて", "寝て聞いて", "目で聞いて", "めめ、聞いて",
                  "めいめい、聞いて", "ねえねえ、言って", "言って言って", "でね、行っていて", "もう一回聞いて", "ねえ、見て",
                  "ええ、聞いて", "目に引いて", "ねえねえ、見て"],
    },
    # Both ways of calling it, in one model. A model of 「Okay ぬぬい」 alone
    # woke on a third of 「オーケー、グーグル」 and 「オーケー、ぬいぐるみ」: it
    # leaned on the first word. So here are many phrases that start the same
    # and end otherwise, for it to have to hear 「ぬぬい」.
    "nunui": {
        "spellings": ["okay, noo noo ee", "okay noonooey", "hi, noo noo ee", "high noonooey"],
        "voicevox": [
            "オーケー、ぬぬい", "オッケー、ぬぬい", "オーケーぬぬい", "おけ、ぬぬい",
            "はい、ぬぬい", "はいっ、ぬぬい", "はーい、ぬぬい", "はいぬぬい",
        ],
        "negative_spellings": ["okay", "okay google", "okay nabu", "hi", "hi there", "okay, no no", "hi, nui gurumi"],
        "negative_voicevox": [
            "オーケー", "オッケー", "はい", "はいはい", "ぬいぐるみ", "ぬぬ", "ぬい", "ねえ、ぬい", "ぬるい", "おけい",
            "オーケー、グーグル", "オーケー、ぬいぐるみ", "オーケー、いいよ", "オーケー、わかった", "オーケー、ぬるい",
            "オーケー、ぬりえ", "オーケー、行こう", "オーケー、にんじん", "オーケー、ぬいで", "オーケー、むずかしい",
            "オーケー、ぬま", "オーケー、ぬのい", "オッケー、グーグル", "オッケー、ぬいぐるみ",
            "はい、ぬいぐるみ", "はい、どうぞ", "はい、いいよ", "はい、わかりました", "はい、ぬるい", "はい、ぬりえ",
            "はい、ぬいで", "はい、グーグル", "はい、ぬま", "はい、にんじん", "はーい、どうぞ", "はい、ぬのい",
            "かわいいぬいぐるみ", "ぬいぐるみがほしい", "このぬいぐるみ", "おいしい", "けっこう", "たいへん", "まいにち",
        ],
        # One sound away from 「ぬぬい」, after either way of calling. The model
        # above woke on half of 「オーケー、ぬるい」 and 「はい、ぬのい」. These
        # go in their own folders (negative/<engine>_close), made with --close.
        "close": [first + word for word in [
            "ぬるい", "ぬのい", "ぬくい", "ぬむい", "ぬぬえ", "ぬぬ", "ぬうい", "むぬい", "ぬぬり", "ぬぐい", "ののい",
            "ねねい", "ぬぬあ", "ぬんい", "ぬぬき", "ふぬい", "ぬるえ", "ぬぬう", "うぬい", "ぬい", "ぬーい", "るぬい",
        ] for first in ["オーケー、", "はい、"]],
    },
}


def text_of(i, voices, texts):
    """Which text clip i is of: the voices take the texts in turn, and each
    time round a voice gets the next one, so that every text is said about as
    often whatever the number of clips."""
    return texts[(i + i // voices) % len(texts)]


def write_texts(out, rows):
    """texts.tsv: the file name and the text of each clip, for evaluate.py."""
    known = dict(line.rstrip("\n").split("\t", 1) for line in (out / "texts.tsv").open()) \
        if (out / "texts.tsv").exists() else {}
    known.update(rows)
    (out / "texts.tsv").write_text("".join(f"{name}\t{text}\n" for name, text in sorted(known.items())))


def piper(args):
    generator = Path(args.generator).resolve()
    model = generator / "models" / "en_US-libritts_r-medium.pt"
    if not (generator / "piper_sample_generator").exists():
        sys.exit(f"{generator} is not a checkout of https://github.com/rhasspy/piper-sample-generator")
    if not model.exists():
        sys.exit(f"{model} not found: see README.md")
    def run(texts, out, count):
        out.mkdir(parents=True, exist_ok=True)
        per_text = max(1, count // len(texts))
        for i, text in enumerate(texts):
            # The generator writes 0.wav, 1.wav... so give each text its own folder.
            sub = out / f"t{i}"
            # Run as a module from the checkout, without installing it: it pins
            # an older audiomentations than microWakeWord's.
            subprocess.run([sys.executable, "-m", "piper_sample_generator", text, "--model", str(model),
                            "--max-samples", str(per_text), "--batch-size", str(min(per_text, args.batch_size)),
                            "--output-dir", str(sub.resolve())], check=True, cwd=generator)
    w = WORDS[args.word]
    run(w["spellings"], Path(args.out) / "positive" / "piper", args.count)
    run(w["negative_spellings"], Path(args.out) / "negative" / "piper", args.negatives)


def voicevox_request(path, params, body=None):
    url = f"{VOICEVOX_URL}{path}?{urllib.parse.urlencode(params)}"
    if path == "/speakers":
        req = urllib.request.Request(url)
    else:
        data = b"" if body is None else json.dumps(body).encode()
        req = urllib.request.Request(url, data=data, method="POST", headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as res:
        return res.read()


def write_16k(wav_bytes, path):
    """Writes a WAV as 16kHz mono 16-bit, without the silence around the
    speech. The streaming model hears the last 1.5s of a clip (train.py), so
    silence after the word pushes the start of the word out of it. Returns
    the seconds written."""
    import io
    import numpy as np
    from scipy.signal import resample_poly
    with wave.open(io.BytesIO(wav_bytes)) as w:
        rate = w.getframerate()
        x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32)
        if w.getnchannels() == 2:
            x = x.reshape(-1, 2).mean(axis=1)
    y = resample_poly(x, 16000, rate) if rate != 16000 else x
    frame = 320  # 20ms
    energy = np.sqrt(np.array([(y[i:i + frame] ** 2).mean() for i in range(0, max(len(y) - frame, 1), frame)]))
    loud = np.where(energy > 0.03 * energy.max())[0]
    if len(loud):
        # Keep 60ms on each side.
        y = y[max(0, (loud[0] - 3) * frame):(loud[-1] + 4) * frame]
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(np.clip(y, -32768, 32767).astype(np.int16).tobytes())
    return len(y) / 16000


def voicevox(args):
    speakers = json.loads(voicevox_request("/speakers", {}))
    styles = [(s["name"], st["id"]) for s in speakers for st in s["styles"]]
    print(f"{len(styles)} VOICEVOX styles", file=sys.stderr)
    rng = random.Random(args.seed)
    def run(texts, out, count):
        out.mkdir(parents=True, exist_ok=True)
        for i in range(count):
            name, style = rng.choice(styles)
            text = rng.choice(texts)
            query = json.loads(voicevox_request("/audio_query", {"text": text, "speaker": style}))
            query["speedScale"] = rng.uniform(0.85, 1.3)
            query["pitchScale"] = rng.uniform(-0.08, 0.08)
            query["intonationScale"] = rng.uniform(0.7, 1.5)
            query["prePhonemeLength"] = 0.1
            query["postPhonemeLength"] = 0.1
            wav = voicevox_request("/synthesis", {"speaker": style}, query)
            write_16k(wav, out / f"{i:05d}_s{style}.wav")
            if i % 100 == 0:
                print(f"{out}: {i}/{count} ({name})", file=sys.stderr)
    w = WORDS[args.word]
    run(w["voicevox"], Path(args.out) / "positive" / "voicevox", args.count)
    run(w["negative_voicevox"], Path(args.out) / "negative" / "voicevox", args.negatives)


def say(args):
    """macOS only. Uses the texts written for VOICEVOX."""
    listing = subprocess.run(["say", "-v", "?"], check=True, capture_output=True, text=True).stdout
    voices = [line.split("ja_JP")[0].strip() for line in listing.splitlines() if "ja_JP" in line]
    if not voices:
        sys.exit("no ja_JP voices: add some in System Settings > Accessibility > Spoken Content")
    print(f"{len(voices)} voices: {', '.join(voices)}", file=sys.stderr)
    rng = random.Random(args.seed)
    def run(texts, out, count):
        out.mkdir(parents=True, exist_ok=True)
        rows = {}
        for i in range(count):
            # Only the speed is random.
            voice, text = voices[i % len(voices)], text_of(i, len(voices), texts)
            path = out / f"{i:05d}_{voice.split()[0]}.wav"
            rows[path.name] = text
            rate = rng.randint(130, 280)
            if path.exists():
                continue
            for attempt in range(3):  # say now and then hangs, above all on a busy machine
                try:
                    subprocess.run(["say", "-v", voice, "-r", str(rate), "--data-format=LEI16@16000",
                                    "-o", str(path), text], check=True, timeout=60)
                    break
                except subprocess.TimeoutExpired:
                    path.unlink(missing_ok=True)
            else:
                continue
            write_16k(path.read_bytes(), path)
        write_texts(out, rows)
    w = WORDS[args.word]
    run(w["voicevox"], Path(args.out) / "positive" / "say", args.count)
    run(w["negative_voicevox"], Path(args.out) / "negative" / "say", args.negatives)
    if args.close:
        run(w["close"], Path(args.out) / "negative" / "say_close", args.close)
    if args.heard:
        run(w["heard"], Path(args.out) / "negative" / "say_heard", args.heard)


OPENAI_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer", "verse",
                 "marin", "cedar"]
GEMINI_VOICES = [
    "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe", "Enceladus",
    "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar",
    "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia",
    "Sadaltager",
]
# How a cloud voice is told to speak.
STYLES = [
    "ふつうの速さで、はっきりと。", "少し早口で、気軽に。", "やさしく呼びかけるように、間をあけずに。",
    "元気よく、明るく、テンポよく。", "小さな声で、ぼそっと、短く。", "少し離れた相手に呼びかけるように、大きめの声で。",
    "子どもに話しかけるように、高めの声で、テンポよく。", "低く落ち着いた声で、短く。", "急いでいるように、早口で。",
    "そっけなく、短く。",
]
# --people: who is speaking, for a voice to sound like someone else (the
# clips go to folders of their own, gemini_people...).
PEOPLE = [
    "幼い子どもが、高い声で、舌足らずに。", "小学生の男の子が、元気に、早口で。", "小学生の女の子が、甘えるように。",
    "十代の男の子が、ぶっきらぼうに、ぼそっと。", "年配の女性が、ゆっくり、やさしく。", "年配の男性が、低くしわがれた声で。",
    "低い声の男性が、短く、そっけなく。", "眠そうに、あくびまじりで、力なく。", "ささやき声で、息まじりに。",
    "風邪気味の鼻声で。", "笑いながら、楽しそうに。", "関西弁の抑揚で、気軽に。", "遠くの部屋から、大声で呼ぶように。",
    "疲れた声で、ため息まじりに。", "早口で、語尾を伸ばさずに。", "のんびりと、語尾を少し伸ばして。",
]
# The cloud voices read slowly: OpenAI's take 1.3s to 2.6s for 「オーケー、
# ぬぬい」, which a person says in about a second, and the streaming model
# hears only 1.5s (train.py). So a reading is sped up with ffmpeg to a random
# length in this range, and one that would need more than MAX_TEMPO is left out.
CLOUD_SECONDS = (0.95, 1.45)
MAX_TEMPO = 1.6
# Now and then a voice says only a part of the word.
MIN_SECONDS = 0.7


class OutOfQuota(Exception):
    """No more requests today: run the same command again later, and it goes
    on from where it stopped."""


def cloud(args, engine, voices, synthesize, batch=None):
    """Samples from a speech API: synthesize(voice, text, style) returns a WAV.
    Every voice says every text; the style is random. With batch, a function
    that takes [(key, voice, text, style)] and yields (key, WAV or None), the
    clips are asked for many at a time instead."""
    import time
    from concurrent.futures import ThreadPoolExecutor
    import threading
    rng = random.Random(args.seed)
    lock = threading.Lock()
    next_at = [0.0]
    spent = []  # set when the day's quota is gone: the rest is left for another run
    def pace():
        # --rpm: the requests start this far apart, whatever --jobs is.
        if args.rpm:
            with lock:
                wait = next_at[0] - time.monotonic()
                next_at[0] = max(next_at[0], time.monotonic()) + 60 / args.rpm
            if wait > 0:
                time.sleep(wait)
    def done(path):
        return any(path.with_suffix(x).exists() for x in [".wav", ".toolong", ".tooshort"])
    def finish(job, wav):
        path, voice, text, style, positive, target, speedup = job
        seconds = write_16k(wav, path)
        # A word like the wake word is sped up as much, so that the speed
        # does not tell them apart.
        tempo = seconds / target if positive else speedup
        if positive and seconds < MIN_SECONDS:
            path.rename(path.with_suffix(".tooshort"))
        elif tempo > MAX_TEMPO:
            path.rename(path.with_suffix(".toolong"))
        elif tempo > 1.02:
            raw = path.with_suffix(".raw.wav")
            path.rename(raw)
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(raw), "-filter:a", f"atempo={tempo:.3f}",
                            "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", str(path)], check=True)
            raw.unlink()
    def one(job):
        path, voice, text, style = job[:4]
        if done(path):
            return
        for attempt in range(5):
            if spent:
                return
            try:
                pace()
                wav = synthesize(voice, text, style)
                break
            except OutOfQuota as e:
                if not spent:
                    print(f"stopping: {e}", file=sys.stderr)
                spent.append(True)
                return
            except Exception as e:
                if attempt == 4:
                    print(f"{path.name}: {e}", file=sys.stderr)
                    return
                if "429" in str(e):
                    print(f"{path.name}: over the rate limit, waiting a minute", file=sys.stderr)
                time.sleep(60 if "429" in str(e) else 3 ** attempt)
        finish(job, wav)
    def run(texts, out, count, positive):
        out.mkdir(parents=True, exist_ok=True)
        jobs = []
        for i in range(count):
            voice, name = voices[i % len(voices)]
            jobs.append((out / f"{i:05d}_{name}.wav", voice, text_of(i, len(voices), texts),
                         rng.choice(PEOPLE if getattr(args, "people", False) else STYLES), positive, rng.uniform(*CLOUD_SECONDS), rng.uniform(1.0, 1.5)))
        write_texts(out, {job[0].name: job[2] for job in jobs})
        if batch:
            todo = {str(job[0]): job for job in jobs if not done(job[0])}
            print(f"{out}: {len(todo)} of {count} to make", file=sys.stderr)
            made = 0
            for key, wav in batch([(key, job[1], job[2], job[3]) for key, job in todo.items()]):
                if wav:
                    finish(todo[key], wav)
                    made += 1
            print(f"{out}: made {made}", file=sys.stderr)
            return
        with ThreadPoolExecutor(args.jobs) as pool:
            for n, _ in enumerate(pool.map(one, jobs)):
                if n % 100 == 0:
                    print(f"{out}: {n}/{count}", file=sys.stderr)
    w = WORDS[args.word]
    run(w["voicevox"], Path(args.out) / "positive" / engine, args.count, True)
    run(w["negative_voicevox"], Path(args.out) / "negative" / engine, args.negatives, False)
    if args.close:
        run(w["close"], Path(args.out) / "negative" / f"{engine}_close", args.close, False)
    if args.heard:
        run(w["heard"], Path(args.out) / "negative" / f"{engine}_heard", args.heard, False)
    if args.ending:
        run(w["ending"], Path(args.out) / "negative" / f"{engine}_ending", args.ending, False)
    if spent:
        print("stopped before the end: run the same command again later", file=sys.stderr)
    out = len(list((Path(args.out) / "positive" / engine).glob("*.too*")))
    print(f"{out} of {args.count} were too slow or cut short and are left out (*.toolong, *.tooshort)", file=sys.stderr)


def openai(args):
    import os
    key = os.environ.get("OPENAI_API_KEY") or sys.exit("set OPENAI_API_KEY")
    def synthesize(voice, text, style):
        # The first words keep it Japanese: without them some voices read
        # 「オーケー」 the English way, which piper covers.
        body = {"model": args.openai_model, "voice": voice, "input": text, "response_format": "wav",
                "instructions": "日本語の話者として、日本語の発音で読む。" + style}
        req = urllib.request.Request("https://api.openai.com/v1/audio/speech", data=json.dumps(body).encode(),
                                     headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.read()
    cloud(args, "openai", [(v, v) for v in OPENAI_VOICES], synthesize)


GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta"


def gemini_voices(key):
    """The prebuilt voices, and the Japanese ones of the voice library."""
    voices = [(v, v) for v in GEMINI_VOICES]
    token = None
    while True:
        params = {"language_code": "ja-JP", "page_size": 100, **({"page_token": token} if token else {})}
        req = urllib.request.Request(f"{GEMINI_URL}/voices?{urllib.parse.urlencode(params)}",
                                     headers={"x-goog-api-key": key})
        with urllib.request.urlopen(req, timeout=60) as res:
            page = json.loads(res.read())
        for v in page.get("voices", []):
            if v["id"] not in GEMINI_VOICES:
                voices.append((v["id"], v.get("display_name", v["id"]).replace(" ", "-").replace("/", "-")))
        token = page.get("next_page_token") or page.get("nextPageToken")
        if not token:
            return voices


def gemini(args):
    import base64
    import os
    key = os.environ.get("GEMINI_API_KEY") or sys.exit("set GEMINI_API_KEY")
    voices = gemini_voices(key)
    print(f"{len(voices)} Gemini voices", file=sys.stderr)
    import itertools
    import threading
    # Each model has its own limit of requests a minute (10 on Tier 1), so
    # take them in turn.
    models = args.gemini_model.split(",")
    turn = itertools.count()
    lock = threading.Lock()
    def synthesize(voice, text, style):
        with lock:
            if not models:
                raise OutOfQuota("every Gemini model is over its requests for the day")
            model = models[next(turn) % len(models)]
        body = {
            "model": model,
            "input": [{"type": "user_input", "content": [
                {"type": "text", "text": text,
                 "annotations": [{"type": "speech_metadata", "style": "日本語の話者として。" + style}]}]}],
            "response_format": {"type": "audio"},
            "generation_config": {"speech_config": [{"voice": voice}]},
        }
        req = urllib.request.Request(f"{GEMINI_URL}/interactions", data=json.dumps(body).encode(),
                                     headers={"x-goog-api-key": key, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=120) as res:
                out = json.loads(res.read())
        except urllib.error.HTTPError as e:
            message = e.read().decode(errors="replace")
            # Tier 1 also allows only 100 requests a day for a model: go on
            # with the others.
            if e.code == 429 and "per day" in message:
                with lock:
                    if model in models:
                        models.remove(model)
                        print(f"{model}: over its requests for the day", file=sys.stderr)
                return synthesize(voice, text, style)
            raise
        audio = [c["data"] for step in out["steps"] if step["type"] == "model_output"
                 for c in step["content"] if c["type"] == "audio"]
        return base64.b64decode(audio[-1])
    def batch(requests):
        """The Batch API: half the price, and not counted in the requests of
        the day. It takes generateContent requests, where the style goes in
        the part's speechMetadata."""
        import time
        from concurrent.futures import ThreadPoolExecutor
        names = args.gemini_model.split(",")
        def call(method, path, body=None):
            for attempt in range(6):
                try:
                    req = urllib.request.Request(f"{GEMINI_URL}/{path}", data=json.dumps(body).encode() if body else None,
                                                 method=method, headers={"x-goog-api-key": key,
                                                                         "Content-Type": "application/json"})
                    with urllib.request.urlopen(req, timeout=300) as res:
                        return json.loads(res.read())
                except Exception as e:
                    detail = e.read().decode(errors="replace")[:300] if isinstance(e, urllib.error.HTTPError) else ""
                    print(f"{method} {path.split(':')[0]}: {e} {detail}", file=sys.stderr)
                    if attempt == 5:
                        raise
                    time.sleep(20 * (attempt + 1))
        def run_chunk(numbered):
            n, chunk = numbered
            model = names[n % len(names)]
            body = {"batch": {"display_name": f"wake-word-{n}", "input_config": {"requests": {"requests": [
                {"request": {"contents": [{"parts": [{"text": text, "speechMetadata": {"style": "日本語の話者として。" + style}}]}],
                             "generationConfig": {"responseModalities": ["AUDIO"], "speechConfig": {
                                 "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}}}},
                 "metadata": {"key": k}} for k, voice, text, style in chunk]}}}}
            try:
                name = call("POST", f"models/{model}:batchGenerateContent", body)["name"]
                while True:
                    time.sleep(30)
                    job = call("GET", name)
                    if job.get("done"):
                        break
            except Exception as e:
                print(f"batch {n} ({model}) failed: {e}", file=sys.stderr)
                return []
            if "error" in job:
                print(f"batch {n} ({model}): {str(job['error'])[:300]}", file=sys.stderr)
                return []
            out = []
            for r in job.get("metadata", {}).get("output", {}).get("inlinedResponses", {}).get("inlinedResponses", []):
                try:
                    data = r["response"]["candidates"][0]["content"]["parts"][0]["inlineData"]["data"]
                    out.append((r["metadata"]["key"], base64.b64decode(data)))
                except (KeyError, IndexError):
                    out.append((r.get("metadata", {}).get("key"), None))
            print(f"batch {n} ({model}): {sum(1 for _, w in out if w)} of {len(chunk)}", file=sys.stderr)
            return out
        chunks = [requests[i:i + args.batch_requests] for i in range(0, len(requests), args.batch_requests)]
        with ThreadPoolExecutor(args.jobs) as pool:
            for results in pool.map(run_chunk, enumerate(chunks)):
                yield from results
    cloud(args, "gemini_people" if args.people else "gemini", voices, synthesize, batch if args.batch else None)


VOICEVOX_URL = "http://127.0.0.1:50021"

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("engine", choices=["piper", "voicevox", "say", "openai", "gemini"])
    p.add_argument("--word", choices=list(WORDS), default="hai_nunui")
    p.add_argument("--out", help="default: samples/<word>")
    p.add_argument("--count", type=int, default=1000, help="clips of the word")
    p.add_argument("--negatives", type=int, help="clips of the words that sound like it (default: half of --count)")
    p.add_argument("--heard", type=int, default=0,
                   help="clips of what speech recognition heard in recordings of the word, where the word has them")
    p.add_argument("--ending", type=int, default=0,
                   help="clips of other phrases that end as the word does, where the word has them (openai, gemini)")
    p.add_argument("--close", type=int, default=0,
                   help="clips of the words one sound away from it, where the word has them (say, openai, gemini)")
    p.add_argument("--generator", default="piper-sample-generator", help="piper-sample-generator checkout")
    p.add_argument("--batch-size", type=int, default=50, help="piper: samples generated at once")
    p.add_argument("--openai-model", default="gpt-4o-mini-tts")
    p.add_argument("--gemini-model", default="gemini-3.8-flash-tts,gemini-3.8-flash-lite-tts",
                   help="one or more, separated by commas and used in turn")
    p.add_argument("--jobs", type=int, default=4, help="openai, gemini: requests at once")
    p.add_argument("--batch", action="store_true", help="gemini: use the Batch API (--jobs batches at once)")
    p.add_argument("--batch-requests", type=int, default=100, help="gemini --batch: clips in a batch")
    p.add_argument("--people", action="store_true",
                   help="gemini: tell the voice who is speaking (a child, an old man, someone half asleep) "
                        "instead of how; the clips go to gemini_people folders")
    p.add_argument("--rpm", type=float, help="openai, gemini: at most this many requests a minute")
    p.add_argument("--voicevox-url", default=VOICEVOX_URL)
    p.add_argument("--seed", type=int, default=1)
    a = p.parse_args()
    VOICEVOX_URL = a.voicevox_url
    a.out = a.out or f"samples/{a.word}"
    a.negatives = a.count // 2 if a.negatives is None else a.negatives
    {"piper": piper, "voicevox": voicevox, "say": say, "openai": openai, "gemini": gemini}[a.engine](a)
