#!/usr/bin/env python3
"""Makes campplus-int8.onnx: downloads CAM++ of 3D-Speaker and quantizes its weights to 8 bits."""
import hashlib
import pathlib
import tempfile
import urllib.request

from onnxruntime.quantization import QuantType, quantize_dynamic

URL = (
    "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/"
    "7829dca2f727a909e19d85983779c16db91a8f98/"
    "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx"
)
SHA256 = "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b"

with urllib.request.urlopen(URL) as response:
    original = response.read()
if hashlib.sha256(original).hexdigest() != SHA256:
    raise SystemExit("The downloaded model is not the expected one.")

with tempfile.TemporaryDirectory() as directory:
    path = pathlib.Path(directory) / "campplus.onnx"
    path.write_bytes(original)
    output = pathlib.Path(__file__).with_name("campplus-int8.onnx")
    quantize_dynamic(path, output, weight_type=QuantType.QUInt8)
print(hashlib.sha256(output.read_bytes()).hexdigest(), output)
