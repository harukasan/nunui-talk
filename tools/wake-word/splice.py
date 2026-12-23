#!/usr/bin/env python3
"""Makes clips that are half the wake word, for a word of two parts
(「ぬぬい、きいて」): a model of it leaned on the second part and woke on
「ねえねえ、きいて」. Written texts of that kind are few; here the other half
is cut from recordings of Japanese speech (FLEURS, which train.py downloads),
different every time, at no cost:

  negative/splice_tail   some speech + the second part of a clip of the word
  negative/splice_head   the first part of a clip of the word + some speech

The clips of the word are cut at their quietest point near the middle (the
pause at the comma). Held-out voices are left out.

  python splice.py --word nunui_kiite --tail 4000 --head 2000
"""
import argparse
import random
import wave
from pathlib import Path

import numpy as np

import train

HERE = Path(__file__).resolve().parent


def read(path):
    import soundfile
    x, rate = soundfile.read(str(path), dtype="float32", always_2d=True)
    assert rate == 16000, path
    return x.mean(axis=1)


def cut_point(x):
    """The quietest 30ms between 30% and 70% of the clip."""
    frame = 480
    lo, hi = int(len(x) * 0.3), int(len(x) * 0.7) - frame
    energy = [float(np.mean(x[i:i + frame] ** 2)) for i in range(lo, hi, 80)]
    return lo + 80 * int(np.argmin(energy)) + frame // 2


def fade(x, n=160):
    x = x.copy()
    ramp = np.linspace(0, 1, n, dtype=np.float32)
    x[:n] *= ramp
    x[-n:] *= ramp[::-1]
    return x


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--word", default="nunui_kiite")
    p.add_argument("--tail", type=int, default=4000)
    p.add_argument("--head", type=int, default=2000)
    p.add_argument("--front", type=int, default=0, help="clips of --front-text + the second part of the word")
    p.add_argument("--front-text", nargs="*", default=["ねえねえ"],
                   help="texts of negative clips (texts.tsv) to put in front")
    p.add_argument("--speech", default=str(HERE / "work" / "fleurs_ja" / "train"))
    p.add_argument("--seed", type=int, default=1)
    p.add_argument("--without", nargs="*", default=[],
                   help="leave out clips from folders that start with these (say: the macOS voices, which a model "
                        "to publish cannot be made from)")
    p.add_argument("--suffix", default="", help="added to the names of the folders written (splice_tail<suffix>)")
    a = p.parse_args()
    rng = random.Random(a.seed)
    samples = HERE / "samples" / a.word
    patterns = train.held_out(samples)
    def usable(f):
        return not train.is_held_out(f.relative_to(samples), patterns) and \
            not any(f.parent.name.startswith(w) for w in a.without)

    words = [f for f in sorted((samples / "positive").glob("*/*.wav")) if usable(f)]
    speech = sorted(Path(a.speech).glob("**/*.wav"))

    def some_speech(level):
        while True:
            x = read(rng.choice(speech))
            n = int(rng.uniform(0.4, 0.8) * 16000)
            if len(x) <= n + 16000:
                continue
            start = rng.randrange(8000, len(x) - n - 8000)
            piece = x[start:start + n]
            rms = float(np.sqrt(np.mean(piece ** 2)))
            if rms > 0.005:  # not a pause
                return fade(piece * (level / rms))

    def write(path, x):
        with wave.open(str(path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(np.clip(x * 32768, -32768, 32767).astype(np.int16).tobytes())

    # A word that sounds like the first part (「ねえねえ」), said alone, in
    # front of the second part of the word: the same as the word but for that.
    if a.front:
        fronts = []
        for table in sorted((samples / "negative").glob("*/texts.tsv")):
            for line in table.read_text().splitlines():
                name, text = line.split("\t", 1)
                f = table.parent / name
                if text in a.front_text and f.exists() and usable(f):
                    fronts.append(f)
        out = samples / "negative" / f"splice_front{a.suffix}"
        out.mkdir(parents=True, exist_ok=True)
        for i in range(a.front):
            f, g = rng.choice(words), rng.choice(fronts)
            x, y = read(f), read(g)
            level = float(np.sqrt(np.mean(x ** 2)))
            y = y * (level / max(float(np.sqrt(np.mean(y ** 2))), 1e-4))
            gap = np.zeros(int(rng.uniform(0.02, 0.12) * 16000), dtype=np.float32)
            write(out / f"{i:05d}_{g.stem}_{f.stem}.wav", np.concatenate([fade(y), gap, fade(x[cut_point(x):])]))
        print(f"{out}: {a.front} from {len(fronts)} clips of {a.front_text}")

    for kind, count in [("tail", a.tail), ("head", a.head)]:
        out = samples / "negative" / f"splice_{kind}{a.suffix}"
        out.mkdir(parents=True, exist_ok=True)
        for i in range(count):
            f = rng.choice(words)
            x = read(f)
            cut = cut_point(x)
            level = float(np.sqrt(np.mean(x ** 2)))
            gap = np.zeros(int(rng.uniform(0.03, 0.12) * 16000), dtype=np.float32)
            if kind == "tail":
                clip = np.concatenate([some_speech(level), gap, fade(x[cut:])])
            else:
                clip = np.concatenate([fade(x[:cut]), gap, some_speech(level)])
            write(out / f"{i:05d}_{f.parent.name}_{f.stem}.wav", clip)
        print(f"{out}: {count}")


if __name__ == "__main__":
    main()
