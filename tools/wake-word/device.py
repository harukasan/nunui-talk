#!/usr/bin/env python3
"""Uses recordings from the device's own microphone to bring the synthetic
samples closer to what the device hears, and to get more out of the
recordings themselves.

  python device.py eq --word nunui_kiite      # work/device_eq.npy: the tone of the device's mic
  python device.py vary --word nunui_kiite    # the recordings at other pitches and speeds
  python device.py splice --word nunui_kiite  # halves of the recordings with other speech

`eq` compares the average spectrum of the recorded clips of the word
(samples/<word>/positive/recorded) with that of the synthetic ones and makes
a filter of the difference; `train.py features --device-eq` puts a share of
the synthetic clips through it. `vary` and `splice` write folders next to
the recordings (recorded_vary, recorded_close_vary, rec_splice_*).
"""
import argparse
import random
import wave
from pathlib import Path

import numpy as np

import splice as sp
import train

HERE = Path(__file__).resolve().parent
EQ = HERE / "work" / "device_eq.npy"


def spectrum(files, n=1024):
    total, count = np.zeros(n // 2 + 1), 0
    window = np.hanning(n)
    for f in files:
        x = sp.read(f)
        x = x / (np.sqrt(np.mean(x ** 2)) + 1e-9)
        for i in range(0, len(x) - n, n // 2):
            total += np.abs(np.fft.rfft(x[i:i + n] * window)) ** 2
            count += 1
    return total / max(count, 1)


def make_eq(samples, n=1024):
    recorded = sorted({f.resolve() for f in (samples / "positive" / "recorded").glob("*_x00.wav")})
    synthetic = sorted((samples / "positive" / "gemini").glob("*.wav"))[:600]
    gain = np.sqrt(spectrum(recorded, n) / (spectrum(synthetic, n) + 1e-12))
    # Smooth over a third of an octave or so, and keep it within +-15dB of the middle.
    db = 20 * np.log10(gain + 1e-9)
    smooth = np.array([db[max(1, int(i / 1.12)):int(i * 1.12) + 2].mean() for i in range(len(db))])
    smooth -= np.median(smooth[10:400])
    smooth = np.clip(smooth, -15, 15)
    np.save(EQ, smooth)
    freqs = np.fft.rfftfreq(n, 1 / 16000)
    for hz in [100, 200, 400, 800, 1600, 3200, 6400]:
        print(f"{hz:5d}Hz {smooth[np.argmin(abs(freqs - hz))]:+.1f}dB")
    print(f"from {len(recorded)} recorded and {len(synthetic)} synthetic clips -> {EQ}")


def apply_eq(x, curve=None):
    curve = np.load(EQ) if curve is None else curve
    n = (len(curve) - 1) * 2
    fir = np.fft.irfft(10 ** (curve / 20))
    fir = np.roll(fir, n // 2) * np.hanning(n)
    return np.convolve(x, fir, mode="same").astype(np.float32)


def write(path, x):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(np.clip(x * 32768, -32768, 32767).astype(np.int16).tobytes())


def vary(samples, per, rng):
    """Other pitches (other people, roughly) and speeds."""
    import librosa
    for source, out in [("positive/recorded", "positive/recorded_vary"),
                        ("negative/recorded_close", "negative/recorded_close_vary")]:
        (samples / out).mkdir(parents=True, exist_ok=True)
        # Not from the held out recordings: what is made from them would be
        # trained on, and evaluate.py would still count them as unheard.
        patterns = train.held_out(samples)
        files = [f for f in sorted((samples / source).glob("*_x00.wav"))
                 if not train.is_held_out(f.relative_to(samples), patterns)]
        for f in files:
            x = sp.read(f)
            for k in range(per):
                y = librosa.effects.pitch_shift(x, sr=16000, n_steps=rng.uniform(-3, 5))
                y = librosa.effects.time_stretch(y, rate=rng.uniform(0.88, 1.15))
                write(samples / out / f"{f.stem[:-4]}_v{k:02d}.wav", y)
        print(f"{samples / out}: {len(files) * per}")


def splices(samples, rng, speech_dir, count):
    patterns = train.held_out(samples)
    words = [f for f in sorted((samples / "positive" / "recorded").glob("*_x00.wav"))
             if not train.is_held_out(f.relative_to(samples), patterns)]
    speech = sorted(Path(speech_dir).glob("**/*.wav"))
    fronts = []
    for table in sorted((samples / "negative").glob("*/texts.tsv")):
        for line in table.read_text().splitlines():
            name, text = line.split("\t", 1)
            f = table.parent / name
            if text == "ねえねえ" and f.exists() and not train.is_held_out(f.relative_to(samples), patterns):
                fronts.append(f)

    def some_speech(level):
        while True:
            x = sp.read(rng.choice(speech))
            n = int(rng.uniform(0.4, 0.8) * 16000)
            if len(x) <= n + 16000:
                continue
            start = rng.randrange(8000, len(x) - n - 8000)
            piece = apply_eq(x[start:start + n])
            rms = float(np.sqrt(np.mean(piece ** 2)))
            if rms > 0.002:
                return sp.fade(piece * (level / rms))

    for kind in ["tail", "head", "front"]:
        out = samples / "negative" / f"rec_splice_{kind}"
        out.mkdir(parents=True, exist_ok=True)
        for i in range(count):
            x = sp.read(rng.choice(words))
            cut = sp.cut_point(x)
            level = float(np.sqrt(np.mean(x ** 2)))
            gap = x[:int(rng.uniform(0.03, 0.12) * 16000)] * 0.5  # the room, not digital silence
            if kind == "tail":
                clip = np.concatenate([some_speech(level), gap, x[cut:]])
            elif kind == "head":
                clip = np.concatenate([x[:cut], gap, some_speech(level)])
            else:
                y = apply_eq(sp.read(rng.choice(fronts)))
                y = y * (level / max(float(np.sqrt(np.mean(y ** 2))), 1e-5))
                clip = np.concatenate([sp.fade(y), gap, x[cut:]])
            write(out / f"{i:05d}.wav", clip)
        print(f"{out}: {count}")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("step", choices=["eq", "vary", "splice"])
    p.add_argument("--word", default="nunui_kiite")
    p.add_argument("--per", type=int, default=12, help="vary: versions of each recording")
    p.add_argument("--count", type=int, default=800, help="splice: clips of each kind")
    p.add_argument("--speech", default=str(HERE / "work" / "fleurs_ja" / "train"))
    p.add_argument("--seed", type=int, default=1)
    a = p.parse_args()
    samples = HERE / "samples" / a.word
    rng = random.Random(a.seed)
    if a.step == "eq":
        make_eq(samples)
    elif a.step == "vary":
        vary(samples, a.per, rng)
    else:
        splices(samples, rng, a.speech, a.count)
