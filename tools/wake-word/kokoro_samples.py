#!/usr/bin/env python3
"""Samples from Kokoro (Apache-2.0, runs on this machine), in voices that are
mixes of its voices: each clip is a Japanese voice blended with one or two
of the 54 voices of all its languages, at its own speed, so that no two
clips are quite the same speaker.

Kokoro needs Python 3.12 and its own packages, apart from the training's:

  uv venv --python 3.12 work/kokoro-venv
  uv pip install --python work/kokoro-venv/bin/python "kokoro>=0.9" "misaki[ja]" soundfile
  work/kokoro-venv/bin/python -m unidic download
  work/kokoro-venv/bin/python kokoro_samples.py --word nunui_kiite --count 2000 --negatives 2000 --close 1000

Writes samples/<word>/positive/kokoro, negative/kokoro and
negative/kokoro_close, with texts.tsv, as make_samples.py does.
"""
import argparse
import random
import sys
import wave
from pathlib import Path

import numpy as np

import make_samples as ms

HERE = Path(__file__).resolve().parent
JAPANESE = ["jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro", "jm_kumo"]
SECONDS = ms.CLOUD_SECONDS  # how long the word may take, as for the cloud voices


def trim(x, rate, floor=0.02, pad=0.03):
    loud = np.flatnonzero(np.abs(x) > floor * np.max(np.abs(x)))
    if not len(loud):
        return x
    return x[max(0, loud[0] - int(pad * rate)):loud[-1] + int(pad * rate)]


def to_16k(x, rate):
    n = int(len(x) * 16000 / rate)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x) if rate != 16000 else x


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--word", choices=list(ms.WORDS), default="nunui_kiite")
    p.add_argument("--count", type=int, default=2000)
    p.add_argument("--negatives", type=int, default=2000)
    p.add_argument("--close", type=int, default=0)
    p.add_argument("--seed", type=int, default=1)
    a = p.parse_args()
    from huggingface_hub import list_repo_files
    from kokoro import KPipeline
    pipeline = KPipeline(lang_code="j", repo_id="hexgrad/Kokoro-82M")
    names = sorted(f.split("/")[-1][:-3] for f in list_repo_files("hexgrad/Kokoro-82M") if f.startswith("voices/"))
    voices = {n: pipeline.load_voice(n) for n in names}
    print(f"{len(voices)} voices", file=sys.stderr)
    rng = random.Random(a.seed)
    samples = HERE / "samples" / a.word

    def voice():
        base = rng.choice(JAPANESE)
        others = rng.sample([n for n in names if n != base], rng.choice([0, 1, 1, 2]))
        weight = rng.uniform(0.45, 0.8) if others else 1.0
        mix = voices[base] * weight
        for n in others:
            mix = mix + voices[n] * ((1 - weight) / len(others))
        return mix

    def run(texts, out, count, word):
        out.mkdir(parents=True, exist_ok=True)
        rows = {}
        for i in range(count):
            text = texts[i % len(texts)]
            path = out / f"{i:05d}-{i % 10}.wav"
            v, speed = voice(), rng.uniform(0.9, 1.5)
            if path.exists():
                rows[path.name] = text
                continue
            audio = np.concatenate([np.asarray(part) for _, _, part in pipeline(text, voice=v, speed=speed)])
            x = to_16k(trim(audio.astype(np.float32), 24000), 24000)
            if word and not SECONDS[0] - 0.25 <= len(x) / 16000 <= SECONDS[1] + 0.1:
                continue  # too drawn out, or cut short, to be the word as a person says it
            with wave.open(str(path), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(16000)
                w.writeframes((np.clip(x / (np.max(np.abs(x)) + 1e-9) * 0.7, -1, 1) * 32767).astype(np.int16).tobytes())
            rows[path.name] = text
        ms.write_texts(out, rows)
        print(f"{out}: {len(rows)}", file=sys.stderr)

    w = ms.WORDS[a.word]
    run(w["voicevox"], samples / "positive" / "kokoro", a.count, True)
    run(w["negative_voicevox"], samples / "negative" / "kokoro", a.negatives, False)
    if a.close:
        run(w["close"], samples / "negative" / "kokoro_close", a.close, False)


if __name__ == "__main__":
    main()
