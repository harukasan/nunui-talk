#!/usr/bin/env python3
"""Runs a trained streaming model over the samples as they are (no noise
added), and prints, for each folder of samples/<word>/, how many clips it
woke on. For positive/ that should be most, for negative/ few.

  python evaluate.py --word okay_nunui                       # the model train.py made
  python evaluate.py --word okay_nunui --cutoff 0.9 --model some.tflite

Most of these clips were trained on, so the numbers flatter the model. The
ones that samples/<word>/heldout.txt names were not (train.py), and are
counted apart as "held out": voices the model has never heard, which is the
closer guess of how it does with a new person. The last line is the wakes
per hour on Japanese speech without the word (--ambient). For the rate on
the device, use host/wake-host on recordings.
"""
import argparse
import random
from collections import deque
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent


def read_16k(path):
    import soundfile  # FLEURS is 32-bit float, which the wave module does not read
    x, rate = soundfile.read(str(path), dtype="float32", always_2d=True)
    x = x.mean(axis=1)
    if rate != 16000:
        from scipy.signal import resample_poly
        x = resample_poly(x, 16000, rate)
    return np.clip(x * 32768, -32768, 32767).astype(np.int16)


def peak(models, clip, window):
    """The highest mean of `window` probabilities in a row, as the firmware
    takes it, with silence around the clip. With more than one model (one
    for each way of saying the word, running side by side), the highest of
    any of them."""
    from microwakeword.inference import Model
    silence = np.zeros(8000, dtype=np.int16)
    best = 0.0
    for path in models:
        model = Model(str(path))  # a new one each time: it keeps its state
        recent = deque(maxlen=window)
        for p in model.predict_clip(np.concatenate([silence, clip, silence]), step_ms=10):
            recent.append(float(np.ravel(p)[0]))
            if len(recent) == window:
                best = max(best, sum(recent) / window)
    return best


def ambient(models, folder, cutoffs, window, limit):
    """Wakes per hour over recordings without the word (Japanese talk, by
    default the test part of FLEURS that train.py downloads): the clips of a
    folder run through the model one after another, as one long recording.
    After a wake the next second is not counted again. With more than one
    model, a wake of any of them counts."""
    from microwakeword.audio.audio_utils import generate_features_for_clip
    from microwakeword.inference import Model
    files = sorted(Path(folder).glob("**/*.wav"))[:limit]
    models = [(Model(str(path)), deque(maxlen=window)) for path in models]
    wakes, quiet_until, frames = {c: 0 for c in cutoffs}, {c: 0 for c in cutoffs}, 0
    step = None
    for f in files:
        clip = read_16k(f)
        spectrogram = generate_features_for_clip(clip, step_ms=10)
        rows = [model.predict_spectrogram(spectrogram) for model, _ in models]
        step = step or (len(clip) / 16000) / max(len(rows[0]), 1)
        for row in zip(*rows):
            frames += 1
            mean = 0.0
            for p, (_, recent) in zip(row, models):
                recent.append(float(np.ravel(p)[0]))
                if len(recent) == window:
                    mean = max(mean, sum(recent) / window)
            for c in cutoffs:
                if mean > c and frames >= quiet_until[c]:
                    wakes[c] += 1
                    quiet_until[c] = frames + int(1 / step)
    hours = frames * step / 3600
    print(f"{'ambient: ' + Path(folder).parent.name + '/' + Path(folder).name:36}{hours:>5.1f}h"
          + "".join(f"{wakes[c] / hours:>6.1f}/h" for c in cutoffs))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--word", default="hai_nunui")
    p.add_argument("--run", help="the name given to train.py --run")
    p.add_argument("--model", nargs="+",
                   help="default: the one train.py made in work/<word>/ or work/<word>-<run>/. "
                        "Several: models that run side by side, any of which wakes")
    p.add_argument("--cutoff", type=float, nargs="+", default=[0.5, 0.9, 0.97])
    p.add_argument("--window", type=int, default=5)
    p.add_argument("--per-folder", type=int, default=200, help="clips taken at random from each folder")
    p.add_argument("--per-text", type=int, default=150, help="clips taken at random of each text")
    p.add_argument("--seed", type=int, default=1)
    p.add_argument("--ambient", nargs="*",
                   default=[str(HERE / "work" / "fleurs_ja" / "test"), str(HERE / "work" / "common_voice_ja" / "test")],
                   help="recordings without the word, to count wakes per hour on")
    p.add_argument("--ambient-clips", type=int, default=100000)
    a = p.parse_args()
    model = a.model or [HERE / "work" / (f"{a.word}-{a.run}" if a.run else a.word) / "trained_model"
                        / "tflite_stream_state_internal_quant" / "stream_state_internal_quant.tflite"]
    import train
    samples = HERE / "samples" / a.word
    patterns = train.held_out(samples)
    rng = random.Random(a.seed)
    print(f"{'':36}{'clips':>6}" + "".join(f"{'>' + str(c):>8}" for c in a.cutoff))
    for kind in ["positive", "negative"]:
        for folder in sorted(p for p in (samples / kind).iterdir() if p.is_dir()):
            every = sorted(folder.glob("**/*.wav"))
            held = [f for f in every if train.is_held_out(f.relative_to(samples), patterns)]
            held_set = set(held)
            for label, files in [("", [f for f in every if f not in held_set]), (" (held out)", held)]:
                if not files:
                    continue
                files = rng.sample(files, min(len(files), a.per_folder))
                peaks = np.array([peak(model, read_16k(f), a.window) for f in files])
                print(f"{kind + '/' + folder.name + label:36}{len(files):>6}"
                      + "".join(f"{100 * (peaks > c).mean():>7.0f}%" for c in a.cutoff))
    # By what is said (make_samples.py writes texts.tsv), over all the
    # voices, with the held-out ones apart for the word itself.
    for kind in ["positive", "negative"]:
        by_text = {}
        for table in sorted((samples / kind).glob("*/texts.tsv")):
            for line in table.read_text().splitlines():
                name, text = line.split("\t", 1)
                f = table.parent / name
                if f.exists():
                    held = kind == "positive" and train.is_held_out(f.relative_to(samples), patterns)
                    by_text.setdefault((text, held), []).append(f)
        if by_text:
            print()
        for (text, held), files in sorted(by_text.items(), key=lambda kv: (kv[0][1], kv[0][0])):
            files = rng.sample(files, min(len(files), a.per_text))
            peaks = np.array([peak(model, read_16k(f), a.window) for f in files])
            label = f"{kind}: {text}" + (" (held out)" if held else "")
            # East Asian characters are two columns wide.
            width = sum(2 if ord(ch) > 0x2E7F else 1 for ch in label)
            print(label + " " * max(1, 44 - width) + f"{len(files):>6}"
                  + "".join(f"{100 * (peaks > c).mean():>7.0f}%" for c in a.cutoff))
    for folder in a.ambient:
        if Path(folder).exists():
            ambient(model, folder, a.cutoff, a.window, a.ambient_clips)
