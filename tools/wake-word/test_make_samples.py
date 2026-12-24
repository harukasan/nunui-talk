"""Tests of make_samples.py that need no speech engine.

    python -m unittest test_make_samples
"""
import tempfile
import unittest
from collections import Counter
from pathlib import Path

import make_samples


class TextOfTest(unittest.TestCase):
    def check(self, voices, texts, rounds=None):
        texts = [f"t{k}" for k in range(texts)]
        count = voices * (rounds or len(texts))
        said = {}
        for i in range(count):
            said.setdefault(i % voices, set()).add(make_samples.text_of(i, voices, texts))
        for voice in range(voices):
            self.assertEqual(said[voice], set(texts), f"voice {voice} of {voices}, {len(texts)} texts")
        counts = Counter(make_samples.text_of(i, voices, texts) for i in range(count))
        self.assertLessEqual(max(counts.values()) - min(counts.values()), voices)

    def test_every_voice_says_every_text(self):
        # 13 voices and 14 texts: with the voice's text fixed, one text was never said.
        for voices, texts in [(13, 14), (13, 13), (13, 12), (13, 40), (4, 3), (1, 5), (29, 6)]:
            self.check(voices, texts)


class WriteTextsTest(unittest.TestCase):
    def test_made_clips_keep_their_text(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            make_samples.write_texts(out, {"00000_a.wav": "old", "00001_b.wav": "old"})
            (out / "00000_a.wav").write_bytes(b"")  # made; 00001_b.wav was not (stopped by a quota)
            make_samples.write_texts(out, {"00000_a.wav": "new", "00001_b.wav": "new", "00002_c.wav": "c"})
            self.assertEqual((out / "texts.tsv").read_text(),
                             "00000_a.wav\told\n00001_b.wav\tnew\n00002_c.wav\tc\n")


if __name__ == "__main__":
    unittest.main()
