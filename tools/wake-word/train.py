#!/usr/bin/env python3
"""Trains a microWakeWord model of a wake word (WORDS, chosen with --word)
from the samples that make_samples.py and the recordings put in
samples/<word>/, and writes the model and its manifest for the firmware
(firmware/storage/etc/wake_word/<word>.*).

It follows microWakeWord's basic_training_notebook.ipynb (Apache-2.0), as
steps you can run one by one:

  python train.py download                # augmentation audio and negative features (~10GB)
  python train.py --word okay_nunui features   # augments samples/okay_nunui/ into features
  python train.py --word okay_nunui train      # trains, quantizes, and tests the streaming model
  python train.py --word okay_nunui export     # writes okay_nunui.tflite and okay_nunui.json

Training takes about 15 minutes on the CPU of an M1 Max. Needs Python 3.10 to
3.12, and: pip install git+https://github.com/OHF-Voice/micro-wake-word
The augmentation audio (AudioSet, FMA) and the negative features carry
mixed licenses: treat the model as for personal, non-commercial use, and keep
it out of the public repository (firmware/.gitignore does).
"""
import argparse
import fnmatch
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORK = Path(os.environ.get("WAKE_WORK", HERE / "work"))
FIRMWARE_STORAGE = HERE.parent.parent / "firmware" / "storage" / "etc" / "wake_word"
# The name of each word's files, and the word as the manifest names it.
WORDS = {"hai_nunui": "はい、ぬぬい", "okay_nunui": "Okay ぬぬい", "nunui": "Okay ぬぬい / はい、ぬぬい",
         "nunui_kiite": "ぬぬい、きいて"}
# Set from --word. The downloads in WORK are shared by the words; the
# features and the trained model go in WORK/<word>.
NAME = None
SAMPLES = None
# The folder of this training in WORK: the word, or <word>-<run> with --run,
# to train the same word in more than one way.
RUN = None
EXCLUDE = []
EXCLUDE_TEXT = []
DEVICE_EQ = 0.0
DEVICE_RNG = None
DEVICE_CURVE = None
# --public: only sounds that a model to publish can be made from (see the README).
PUBLIC = False
# Clips left out of --public: macOS voices (Apple's license allows only personal,
# non-commercial use). See README.md, 「公開できるモデル」.
PUBLIC_EXCLUDE = ["*/say*/*"]


def negatives_dir():
    return WORK / ("public_negatives" if PUBLIC else "negative_datasets")


def background_paths():
    if PUBLIC:
        paths = [str(WORK / "musan" / "noise"), str(WORK / "musan" / "music")]
    else:
        paths = [str(WORK / "fma_16k"), str(WORK / "audioset_16k")]
    # work/device_room: recordings of the room from the device's microphone, if there are any.
    return paths + ([str(WORK / "device_room")] * 2 if (WORK / "device_room").exists() else [])

AUDIOSET_SHARDS = ["06", "07", "08", "09"]
NEGATIVE_FEATURES = "https://huggingface.co/datasets/kahrendt/microwakeword/resolve/main/"


def fetch(url, path):
    sh("curl", "-fL", "--retry", "3", "-o", path, url)


def sh(*cmd, cwd=None):
    print("+", " ".join(str(c) for c in cmd), file=sys.stderr)
    subprocess.run([str(c) for c in cmd], check=True, cwd=cwd)


def save_16k(rows, out_dir, rename=None):
    import numpy as np
    import scipy.io.wavfile
    from tqdm import tqdm
    out_dir.mkdir(parents=True, exist_ok=True)
    for row in tqdm(rows):
        name = row["audio"]["path"].split("/")[-1]
        name = rename(name) if rename else name
        scipy.io.wavfile.write(out_dir / name, 16000, (row["audio"]["array"] * 32767).astype(np.int16))


def computed_rooms(out, count=300, seed=1):
    """Impulse responses of rooms that are computed, not recorded: the sound
    itself, a few early echoes, and a tail of noise that dies away in 0.15 to
    0.9s (faster in the high frequencies), as loud as the room is live. With
    --public these stand in for the survey of real rooms, which is published
    without a licence."""
    import numpy as np
    import scipy.io.wavfile
    import scipy.signal
    rng = np.random.default_rng(seed)
    out.mkdir(parents=True)
    for i in range(count):
        rt60 = rng.uniform(0.15, 0.9)
        n = int(rt60 * 1.3 * 16000)
        t = np.arange(n) / 16000
        tail = rng.standard_normal(n) * 10 ** (-3 * t / rt60)
        # The high frequencies die away sooner: mix in a duller copy as the time goes.
        dull = scipy.signal.lfilter(*scipy.signal.butter(2, rng.uniform(1500, 4000), fs=16000), tail)
        mix = np.clip(t / rt60, 0, 1)
        tail = tail * (1 - mix) + dull * mix
        start = int(rng.uniform(0.004, 0.02) * 16000)  # the first echo comes after the sound itself
        tail[:start] = 0
        tail *= 10 ** (rng.uniform(-18, 0) / 20) / (np.sqrt(np.sum(tail ** 2)) + 1e-9)
        h = tail
        h[0] = 1.0
        for _ in range(rng.integers(2, 7)):
            k = int(rng.uniform(0.002, 0.05) * 16000)
            h[k] += rng.choice([-1, 1]) * rng.uniform(0.1, 0.6) * 10 ** (-3 * k / 16000 / rt60)
        h = h / np.max(np.abs(h)) * 0.9
        scipy.io.wavfile.write(out / f"room_{i:03d}.wav", 16000, (h * 32767).astype(np.int16))


def impulse_paths():
    return [str(WORK / ("computed_rooms" if PUBLIC else "mit_rirs"))]


def download(_args):
    import datasets
    WORK.mkdir(parents=True, exist_ok=True)
    if PUBLIC and not (WORK / "computed_rooms").exists():
        computed_rooms(WORK / "computed_rooms")
    rirs = WORK / "mit_rirs"
    if not PUBLIC and not rirs.exists():
        save_16k(datasets.load_dataset("davidscripka/MIT_environmental_impulse_responses", split="train",
                                       streaming=True), rirs)
    if PUBLIC:
        # MUSAN (CC BY 4.0; each folder has a LICENSE file naming its
        # recordings): noises and music to mix in, in place of AudioSet and FMA.
        musan = WORK / "musan"
        if not musan.exists():
            tar = WORK / "musan_dl" / "musan.tar.gz"
            tar.parent.mkdir(exist_ok=True)
            if not tar.exists():
                fetch("https://openslr.elda.org/resources/17/musan.tar.gz", tar)
            sh("tar", "-xzf", tar, "-C", WORK)
        download_fleurs(["train", "dev", "test"])
        return
    audioset = WORK / "audioset_16k"
    if not audioset.exists():
        # The notebook takes bal_train09.tar, a tenth of the balanced set. The
        # dataset is now parquet files of 500 clips: these four are as much.
        import io
        import librosa
        import numpy as np
        import pyarrow.parquet as pq
        import scipy.io.wavfile
        import soundfile
        from tqdm import tqdm
        partial = WORK / "audioset_16k.partial"
        partial.mkdir(exist_ok=True)
        for shard in AUDIOSET_SHARDS:
            parquet = WORK / "audioset" / f"{shard}.parquet"
            parquet.parent.mkdir(exist_ok=True)
            if not parquet.exists():
                fetch(f"https://huggingface.co/datasets/agkphysics/AudioSet/resolve/main/data/bal_train/{shard}.parquet",
                      parquet)
            for batch in tqdm(pq.ParquetFile(parquet).iter_batches(batch_size=20, columns=["video_id", "audio"])):
                for row in batch.to_pylist():
                    try:
                        x, rate = soundfile.read(io.BytesIO(row["audio"]["bytes"]), dtype="float32", always_2d=True)
                    except Exception as e:  # a broken clip is not worth the run
                        print(f"skipping {row['video_id']}: {e}", file=sys.stderr)
                        continue
                    y = librosa.resample(x.mean(axis=1), orig_sr=rate, target_sr=16000)
                    scipy.io.wavfile.write(partial / f"{row['video_id']}.wav", 16000,
                                           (np.clip(y, -1, 1) * 32767).astype(np.int16))
        partial.rename(audioset)
    fma = WORK / "fma_16k"
    if not fma.exists():
        z = WORK / "fma_xs.zip"
        fetch("https://huggingface.co/datasets/mchl914/fma_xsmall/resolve/main/fma_xs.zip", z)
        sh("unzip", "-q", z, "-d", WORK / "fma")
        files = [str(p) for p in (WORK / "fma").glob("**/*.mp3")]
        ds = datasets.Dataset.from_dict({"audio": files}).cast_column("audio", datasets.Audio(sampling_rate=16000))
        save_16k(ds, fma, lambda n: n.replace(".mp3", ".wav"))
    # Japanese speech (FLEURS, CC BY 4.0: sentences read by many people).
    # The negative features below are of English speech; with these the
    # model also learns, and evaluate.py can count, what Japanese talk does.
    download_fleurs(["train", "test"])
    negatives = WORK / "negative_datasets"
    negatives.mkdir(exist_ok=True)
    for name in ["dinner_party", "dinner_party_eval", "no_speech", "speech"]:
        if not (negatives / name).exists():
            z = negatives / f"{name}.zip"
            fetch(NEGATIVE_FEATURES + f"{name}.zip", z)
            sh("unzip", "-q", z, "-d", negatives)


def download_fleurs(splits):
    fleurs = WORK / "fleurs_ja"
    for split in splits:
        if not (fleurs / split).exists():
            tar = fleurs / f"{split}.tar.gz"
            fleurs.mkdir(exist_ok=True)
            fetch(f"https://huggingface.co/datasets/google/fleurs/resolve/main/data/ja_jp/audio/{split}.tar.gz", tar)
            (fleurs / split).mkdir()
            sh("tar", "-xzf", tar, "-C", fleurs / split)
            tar.unlink()



def make_features(source, out_dir, augmenter_args, repeat_train):
    """Spectrograms of the clips in `source` (recursively), split into
    training, validation and testing, as the notebook does."""
    from microwakeword.audio.augmentation import Augmentation
    from microwakeword.audio.clips import Clips
    from microwakeword.audio.spectrograms import SpectrogramGeneration
    from mmap_ninja.ragged import RaggedMmap

    clips = Clips(input_directory=str(source), file_pattern="**/*.wav", max_clip_duration_s=None,
                  remove_silence=False, random_split_seed=10, split_count=0.1)
    augmenter = Augmentation(**augmenter_args)
    for split, name, repeat, slide in [("training", "train", repeat_train, 10), ("validation", "validation", 1, 10),
                                       ("testing", "test", 1, 1)]:
        out = out_dir / split
        out.mkdir(parents=True, exist_ok=True)
        # slide_frames=10 reuses each spectrogram shifted by one frame, which
        # stands in for the streaming runs while training in non-streaming mode.
        spectrograms = SpectrogramGeneration(clips=clips, augmenter=augmenter, slide_frames=slide, step_ms=10)
        RaggedMmap.from_generator(out_dir=str(out / "wakeword_mmap"),
                                  sample_generator=spectrograms.spectrogram_generator(split=name, repeat=repeat),
                                  batch_size=100, verbose=True)


# Japanese speech to train on as what is not the word: the name of the feature
# set and the folder of 16kHz recordings in WORK. FLEURS is downloaded here;
# Common Voice (many more speakers, with their own microphones) needs an
# account, see the README.
JAPANESE_SPEECH = [("ja_speech", "fleurs_ja/train"), ("ja_common_voice", "common_voice_ja/train")]
# With --public, in place of the notebook's features of English speech, of
# talk at a table and of other sounds: MUSAN's speech (public domain), noises
# and music, and FLEURS' dev split as the long talk the training validates on.
PUBLIC_SOUNDS = [("musan_speech", "musan/speech", "training"), ("musan_noise", "musan/noise", "training"),
                 ("musan_music", "musan/music", "training"),
                 ("ambient_eval", "fleurs_ja/dev", "validation_ambient"),
                 ("ambient_eval", "fleurs_ja/dev", "testing_ambient")]


def japanese_speech_features(augmenter_args):
    """Features of the Japanese speech: whole sentences, with the rooms and
    noises of the other features. The training takes 1.5s out of one at
    random."""
    sets = [(name, folder, "training") for name, folder in JAPANESE_SPEECH]
    for name, folder, split in sets + (PUBLIC_SOUNDS if PUBLIC else []):
        recording_features(name, folder, split, augmenter_args)


def recording_features(name, folder, split, augmenter_args, piece_s=30):
    import soundfile
    from microwakeword.audio.audio_utils import generate_features_for_clip
    from microwakeword.audio.augmentation import Augmentation
    from mmap_ninja.ragged import RaggedMmap

    out = negatives_dir() / name / split
    files = sorted((WORK / folder).glob("**/*.wav"))
    if out.exists() or not files:
        return
    ambient = split != "training"  # as it is: the rooms and noises are for the training
    augmenter = None if ambient else Augmentation(**{**augmenter_args, "augmentation_duration_s": None,
                                                     "min_jitter_s": 0, "max_jitter_s": 0})

    def spectrograms():
        for path in files:
            x, rate = soundfile.read(str(path), dtype="float32", always_2d=True)  # FLEURS is 32-bit float
            if rate != 16000 or len(x) < 16000:
                continue
            x = x.mean(axis=1)
            # MUSAN's recordings run for minutes: in pieces, each with a room and a noise of its own.
            for start in range(0, len(x) - 16000 + 1, piece_s * 16000):
                piece = x[start:start + piece_s * 16000]
                yield generate_features_for_clip(piece if ambient else augmenter.augment_clip(piece), step_ms=10)

    partial = out.with_name(split + ".partial")
    if partial.exists():
        shutil.rmtree(partial)
    partial.mkdir(parents=True)
    RaggedMmap.from_generator(out_dir=str(partial / (name + "_mmap")),
                              sample_generator=spectrograms(), batch_size=100, verbose=True)
    partial.rename(out)


def held_out(samples):
    """The patterns in samples/<word>/heldout.txt, one a line, matched against
    paths like positive/gemini/00012_Podcaster-3.wav. Those clips are kept
    out of the training, so that evaluate.py can try the model on voices it
    has never heard."""
    path = samples / "heldout.txt"
    if not path.exists():
        return []
    return [line.strip() for line in path.read_text().splitlines() if line.strip() and not line.startswith("#")]


def is_held_out(relative, patterns):
    import fnmatch
    return any(fnmatch.fnmatch(str(relative), pattern) for pattern in patterns)


def link_clips(kind, max_seconds, folders=None, name=None):
    """A folder of links to the clips of samples/<word>/<kind> to train on:
    without the held out ones, and without the ones too long for the model
    to hear whole."""
    import wave
    out = WORK / RUN / "clips" / (name or kind)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    patterns = held_out(SAMPLES) + EXCLUDE
    texts = {}  # what each clip says, where make_samples.py wrote it down
    for table in (SAMPLES / kind).glob("*/texts.tsv"):
        for line in table.read_text().splitlines():
            name, text = line.split("\t", 1)
            texts[table.parent / name] = text
    kept = held = long = 0
    for path in sorted((SAMPLES / kind).glob("**/*.wav")):
        relative = path.relative_to(SAMPLES)
        if folders and not folders(relative.parts[1]):
            continue
        if is_held_out(relative, patterns) or \
                (kind == "positive" and any(fnmatch.fnmatch(texts.get(path, ""), t) for t in EXCLUDE_TEXT)):
            held += 1
            continue
        if max_seconds:
            with wave.open(str(path)) as w:
                if w.getnframes() / w.getframerate() > max_seconds:
                    long += 1
                    continue
        target = out / "_".join(relative.parts[1:])
        # A share of the synthetic clips goes through the tone of the device's
        # microphone (device.py eq); the recordings have it already.
        if DEVICE_EQ and not relative.parts[1].startswith("rec") and DEVICE_RNG.random() < DEVICE_EQ:
            import device
            import splice
            device.write(target, device.apply_eq(splice.read(path), DEVICE_CURVE))
        else:
            target.symlink_to(path.resolve())
        kept += 1
    print(f"{kind}: {kept} clips, {held} held out or excluded, {long} longer than {max_seconds}s left out", file=sys.stderr)
    return out if kept else None


def features(args):
    augmenter_args = dict(
        augmentation_duration_s=3.2,
        augmentation_probabilities={
            "SevenBandParametricEQ": 0.1, "TanhDistortion": 0.1, "PitchShift": 0.1, "BandStopFilter": 0.1,
            "AddColorNoise": 0.1, "AddBackgroundNoise": 0.75, "Gain": 1.0, "RIR": 0.5,
        },
        impulse_paths=impulse_paths(),
        background_paths=background_paths(),
        background_min_snr_db=-5, background_max_snr_db=10,
        min_jitter_s=0.195, max_jitter_s=0.205,
    )
    # The streaming model hears 1.5s, counted from the end of the clip
    # (truncate_start below): a longer clip would teach it the word without
    # its start.
    positive = link_clips("positive", args.max_seconds)
    if not positive:
        sys.exit(f"no samples in {SAMPLES}/positive: run make_samples.py and add recordings")
    make_features(positive, WORK / RUN / "positive_features", augmenter_args, repeat_train=2)
    # Words that sound like it (make_samples.py), so that the model learns to
    # tell 「はい」 and 「ぬいぐるみ」 from the word.
    # A set with no clips this time is removed, or training_config would still
    # train on what an earlier run of features left in it.
    negative = link_clips("negative", None, folders=lambda f: f not in args.closest)
    if negative:
        make_features(negative, WORK / RUN / "hard_negative_features", augmenter_args, repeat_train=1)
    else:
        shutil.rmtree(WORK / RUN / "hard_negative_features", ignore_errors=True)
    # The few words the model cannot tell from the word (「ねえねえ、きいて」):
    # a set of their own, for the training to draw them often (--closest-weight).
    closest = link_clips("negative", None, folders=lambda f: f in args.closest, name="closest") if args.closest else None
    if closest:
        make_features(closest, WORK / RUN / "closest_negative_features", augmenter_args, repeat_train=2)
    else:
        shutil.rmtree(WORK / RUN / "closest_negative_features", ignore_errors=True)
    japanese_speech_features(augmenter_args)


def training_config(steps, rates, time_mask=0, freq_mask=0, hard_weight=3.0, closest_weight=3.0, closest_penalty=3.0):
    negatives = negatives_dir()

    def negative(name, weight, strategy="random"):
        return {"features_dir": str(negatives / name), "sampling_weight": weight, "penalty_weight": 1.0,
                "truth": False, "truncation_strategy": strategy, "type": "mmap"}

    feature_sets = [
        {"features_dir": str(WORK / RUN / "positive_features"), "sampling_weight": 2.0, "penalty_weight": 1.0,
         "truth": True, "truncation_strategy": "truncate_start", "type": "mmap"},
    ]
    if PUBLIC:
        feature_sets += [negative("musan_speech", 5.0), negative("musan_noise", 3.0), negative("musan_music", 3.0),
                         negative("ambient_eval", 0.0, "split")]
    else:
        feature_sets += [negative("speech", 10.0), negative("dinner_party", 10.0), negative("no_speech", 5.0),
                         negative("dinner_party_eval", 0.0, "split")]
    for name, _ in JAPANESE_SPEECH:
        if (negatives / name).exists():
            feature_sets.append(negative(name, 10.0))
    if (WORK / RUN / "hard_negative_features").exists():
        feature_sets.append({"features_dir": str(WORK / RUN / "hard_negative_features"), "sampling_weight": hard_weight,
                             "penalty_weight": 2.0, "truth": False, "truncation_strategy": "random", "type": "mmap"})
    if (WORK / RUN / "closest_negative_features").exists():
        feature_sets.append({"features_dir": str(WORK / RUN / "closest_negative_features"),
                             "sampling_weight": closest_weight, "penalty_weight": closest_penalty, "truth": False,
                             "truncation_strategy": "truncate_start", "type": "mmap"})
    return {
        "window_step_ms": 10,
        "train_dir": str(WORK / RUN / "trained_model"),
        "features": feature_sets,
        "training_steps": steps,
        "positive_class_weight": [1],
        "negative_class_weight": [20],
        "learning_rates": rates,
        "batch_size": 128,
        # SpecAugment: hide up to this many frames (10ms each) and mel bins (of 40), twice each.
        "time_mask_max_size": [time_mask], "time_mask_count": [2 if time_mask else 0],
        "freq_mask_max_size": [freq_mask], "freq_mask_count": [2 if freq_mask else 0],
        "eval_step_interval": 500,
        # 「はい、ぬぬい」 takes about 1s; the streaming model hears at most this much.
        "clip_duration_ms": 1500,
        "target_minimization": 0.9,
        "minimization_metric": None,
        "maximization_metric": "average_viable_recall",
    }


def train(args):
    import yaml
    config = WORK / RUN / "training_parameters.yaml"
    steps = [int(x) for x in args.steps.split(",")]
    rates = [float(x) for x in args.rates.split(",")]
    config.write_text(yaml.dump(training_config(steps, rates, args.time_mask, args.freq_mask, args.hard_weight,
                                                  args.closest_weight, args.closest_penalty)))
    filters = ",".join([str(args.filters)] * 4)
    sh(sys.executable, "-m", "microwakeword.model_train_eval",
       f"--training_config={config}", "--train", "1", "--restore_checkpoint", "1",
       "--test_tf_nonstreaming", "0", "--test_tflite_nonstreaming", "0",
       "--test_tflite_nonstreaming_quantized", "0", "--test_tflite_streaming", "0",
       "--test_tflite_streaming_quantized", "1", "--use_weights", "best_weights",
       # The architecture of the published models (okay_nabu): input stride 3,
       # that is one run every 30ms, which wake_word.cc expects to be <= 8.
       # --filters above 64 makes a larger and slower model than those.
       "mixednet", "--pointwise_filters", filters, "--repeat_in_block", "1, 1, 1, 1",
       "--mixconv_kernel_sizes", "[5], [7,11], [9,15], [23]", "--residual_connection", "0,0,0,0",
       "--first_conv_filters", "32", "--first_conv_kernel_size", "5", "--stride", "3")


def export(args):
    model = WORK / RUN / "trained_model" / "tflite_stream_state_internal_quant" / "stream_state_internal_quant.tflite"
    if not model.exists():
        sys.exit(f"{model} not found: run train first")
    FIRMWARE_STORAGE.mkdir(parents=True, exist_ok=True)
    shutil.copy(model, FIRMWARE_STORAGE / f"{NAME}.tflite")
    manifest = {
        "type": "micro",
        "wake_word": WORDS[NAME],
        "author": "nunui",
        "model": f"{NAME}.tflite",
        "trained_languages": ["ja"],
        "version": 2,
        "micro": {
            # Choose these from the test results printed by train, then on the
            # device with bringup/wake.rb.
            "probability_cutoff": args.cutoff,
            "feature_step_size": 10,
            "sliding_window_size": args.window,
            # The firmware logs the bytes it used when it loads the model.
            "tensor_arena_size": args.arena,
        },
    }
    (FIRMWARE_STORAGE / f"{NAME}.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    print(f"wrote {FIRMWARE_STORAGE}/{NAME}.tflite and .json")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--word", choices=list(WORDS), default="hai_nunui")
    p.add_argument("--public", action="store_true",
                   help="only sounds a model to publish can be made from: MUSAN in place of AudioSet, FMA and the "
                        "notebook's negative features, and none of the macOS voices (folders named say*)")
    p.add_argument("--run", help="a name for this training: its features and model go in work/<word>-<run>")
    sub = p.add_subparsers(dest="step", required=True)
    sub.add_parser("download")
    f = sub.add_parser("features")
    f.add_argument("--max-seconds", type=float, default=1.6, help="leave out longer clips of the word")
    f.add_argument("--exclude", nargs="*", default=[],
                   help="patterns of clips to leave out of this training, as in heldout.txt")
    f.add_argument("--device-eq", type=float, default=0.0,
                   help="share of the synthetic clips to put through work/device_eq.npy (device.py eq)")
    f.add_argument("--closest", nargs="*", default=[],
                   help="folders of negative/ to make a feature set of their own: the words hardest to tell apart")
    f.add_argument("--exclude-text", nargs="*", default=[],
                   help="patterns of what is said (texts.tsv): clips of the word that say it this way are left "
                        "out, to train a model of one way of saying it")
    t = sub.add_parser("train")
    t.add_argument("--steps", default="20000,10000,10000", help="steps of each stage")
    t.add_argument("--rates", default="0.001,0.0005,0.0001", help="learning rate of each stage")
    t.add_argument("--hard-weight", type=float, default=3.0,
                   help="how often the words that sound like it are drawn (the word itself: 2)")
    t.add_argument("--closest-weight", type=float, default=3.0, help="how often the --closest clips are drawn")
    t.add_argument("--closest-penalty", type=float, default=3.0, help="how much a wake on one of them costs")
    t.add_argument("--filters", type=int, default=64, help="width of the model; 64 is that of okay_nabu")
    t.add_argument("--time-mask", type=int, default=0, help="SpecAugment: frames (10ms) hidden at most, twice")
    t.add_argument("--freq-mask", type=int, default=0, help="SpecAugment: mel bins (of 40) hidden at most, twice")
    e = sub.add_parser("export")
    e.add_argument("--cutoff", type=float, default=0.97)
    e.add_argument("--window", type=int, default=5)
    e.add_argument("--arena", type=int, default=30000)
    a = p.parse_args()
    NAME = a.word
    RUN = f"{NAME}-{a.run}" if a.run else NAME
    PUBLIC = a.public
    EXCLUDE = getattr(a, "exclude", []) + (PUBLIC_EXCLUDE if PUBLIC else [])
    EXCLUDE_TEXT = getattr(a, "exclude_text", [])
    DEVICE_EQ = getattr(a, "device_eq", 0.0)
    if DEVICE_EQ:
        import random
        import numpy
        DEVICE_RNG = random.Random(1)
        DEVICE_CURVE = numpy.load(WORK / "device_eq.npy")
    SAMPLES = Path(os.environ.get("WAKE_SAMPLES", HERE / "samples" / NAME))
    {"download": download, "features": features, "train": train, "export": export}[a.step](a)
