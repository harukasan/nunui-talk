"""Tests of which clips train.py trains on (link_clips), with short WAVs in a
temporary folder: no training, downloads or device needed.

    python -m unittest test_train
"""
import tempfile
import unittest
import wave
from pathlib import Path

import train


def write_wav(path, seconds):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(b"\0\0" * int(16000 * seconds))


class SamplesTestCase(unittest.TestCase):
    """train.py pointed at samples and work folders of its own."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.samples = root / "samples"
        self.saved = {k: getattr(train, k) for k in ("SAMPLES", "WORK", "RUN", "EXCLUDE", "EXCLUDE_TEXT", "DEVICE_EQ")}
        train.SAMPLES = self.samples
        train.WORK = root / "work"
        train.RUN = "test"
        train.EXCLUDE = []
        train.EXCLUDE_TEXT = []
        train.DEVICE_EQ = 0.0

    def tearDown(self):
        for k, v in self.saved.items():
            setattr(train, k, v)
        self.tmp.cleanup()


class LinkClipsTest(SamplesTestCase):
    def clips(self, kind="positive", max_seconds=1.6):
        out = train.link_clips(kind, max_seconds)
        return sorted(p.name for p in out.iterdir()) if out else []

    def test_held_out_patterns_are_left_out(self):
        write_wav(self.samples / "positive/gemini/00001_Puck-1.wav", 1.0)
        write_wav(self.samples / "positive/gemini/00002_Puck-3.wav", 1.0)
        write_wav(self.samples / "positive/recorded/kiite_01_x00.wav", 1.0)
        (self.samples / "heldout.txt").write_text("# comment\n*/gemini*/*-3.wav\n\n")
        self.assertEqual(self.clips(), ["gemini_00001_Puck-1.wav", "recorded_kiite_01_x00.wav"])

    def test_exclude(self):
        write_wav(self.samples / "positive/gemini/a.wav", 1.0)
        write_wav(self.samples / "positive/kokoro/b.wav", 1.0)
        train.EXCLUDE = ["*/kokoro*/*"]
        self.assertEqual(self.clips(), ["gemini_a.wav"])

    def test_exclude_text_applies_to_positives_only(self):
        for kind in ("positive", "negative"):
            write_wav(self.samples / kind / "gemini/a.wav", 1.0)
            write_wav(self.samples / kind / "gemini/b.wav", 1.0)
            (self.samples / kind / "gemini/texts.tsv").write_text("a.wav\tはい、ぬぬい\nb.wav\tOkay ぬぬい\n")
        train.EXCLUDE_TEXT = ["はい*"]
        self.assertEqual(self.clips("positive"), ["gemini_b.wav"])
        self.assertEqual(self.clips("negative", None), ["gemini_a.wav", "gemini_b.wav"])

    def test_long_clips_are_left_out(self):
        write_wav(self.samples / "positive/gemini/short.wav", 1.5)
        write_wav(self.samples / "positive/gemini/long.wav", 1.7)
        self.assertEqual(self.clips(), ["gemini_short.wav"])

    def test_public_leaves_out_say(self):
        for folder in ("gemini", "openai", "recorded", "say", "say_close", "say_heard"):
            write_wav(self.samples / "positive" / folder / "a.wav", 1.0)
        train.EXCLUDE = train.PUBLIC_EXCLUDE
        self.assertEqual(self.clips(), ["gemini_a.wav", "openai_a.wav", "recorded_a.wav"])

    def test_nothing_left(self):
        write_wav(self.samples / "positive/say/a.wav", 1.0)
        train.EXCLUDE = train.PUBLIC_EXCLUDE
        self.assertIsNone(train.link_clips("positive", 1.6))



class FeaturesTest(SamplesTestCase):
    """features() without microWakeWord: make_features only makes the folder."""

    def run_features(self, closest):
        from types import SimpleNamespace
        from unittest import mock

        def make(clips, out, *args, **kwargs):
            out.mkdir(parents=True, exist_ok=True)
        with mock.patch.object(train, "make_features", make), \
                mock.patch.object(train, "japanese_speech_features", lambda *a: None), \
                mock.patch.object(train, "impulse_paths", lambda: []), \
                mock.patch.object(train, "background_paths", lambda: []):
            train.features(SimpleNamespace(max_seconds=1.6, closest=closest))
        run = train.WORK / train.RUN
        return sorted(p.name for p in run.iterdir() if p.name.endswith("_features"))

    def test_sets_with_no_clips_are_removed(self):
        write_wav(self.samples / "positive/gemini/a.wav", 1.0)
        write_wav(self.samples / "negative/gemini/a.wav", 1.0)
        write_wav(self.samples / "negative/gemini_close/a.wav", 1.0)
        self.assertEqual(self.run_features(["gemini_close"]),
                         ["closest_negative_features", "hard_negative_features", "positive_features"])
        # Without --closest, the set of an earlier run is not trained on.
        self.assertEqual(self.run_features([]), ["hard_negative_features", "positive_features"])
        # Nothing left of the negatives (all excluded): neither set.
        train.EXCLUDE = ["negative/*"]
        self.assertEqual(self.run_features(["gemini_close"]), ["positive_features"])


if __name__ == "__main__":
    unittest.main()
