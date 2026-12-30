#!/usr/bin/env python3
"""Makes ../test/fixtures/reference.json: what Kaldi's features and the native
ONNX Runtime give for the sound of ../test/sound.ts, which is no recording."""
import json
import pathlib

import kaldi_native_fbank
import numpy as np
import onnxruntime

here = pathlib.Path(__file__).parent
t = np.arange(32000) / 16000
phase = 2 * np.pi * np.cumsum(140 + 20 * np.sin(2 * np.pi * 1.5 * t)) / 16000
sound = sum(np.sin(h * phase) / h * (1 + 0.5 * np.sin(2 * np.pi * (2 + h % 3) * t)) for h in range(1, 25))
samples = np.round(sound / np.abs(sound).max() * 16000).astype(np.float32)
samples *= 0.5 / np.abs(samples).max()

options = kaldi_native_fbank.FbankOptions()
options.frame_opts.dither = 0
options.mel_opts.num_bins = 80
fbank = kaldi_native_fbank.OnlineFbank(options)
fbank.accept_waveform(16000, samples.tolist())
fbank.input_finished()
features = np.array([fbank.get_frame(i) for i in range(fbank.num_frames_ready)], np.float32)
features -= features.mean(0)

session = onnxruntime.InferenceSession(here / "campplus-int8.onnx")
voice = session.run(None, {"x": features[None]})[0][0]
voice /= np.linalg.norm(voice)

(here / "../test/fixtures/reference.json").write_text(
    json.dumps(
        {
            "frames": len(features),
            "features": {str(i): [round(float(v), 4) for v in features[i]] for i in (0, 100)},
            "voice": [round(float(v), 5) for v in voice],
        }
    )
    + "\n"
)
