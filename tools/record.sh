#!/usr/bin/env bash
# Records 16kHz/16bit/mono WAV from the default microphone. Stop with Ctrl-C.
# Usage: tools/record.sh sample.wav
set -euo pipefail
out=${1:?usage: $0 out.wav}
echo "Recording to $out. Press Ctrl-C to stop." >&2
if command -v arecord >/dev/null; then
  arecord -f S16_LE -r 16000 -c 1 "$out"
elif command -v pw-record >/dev/null; then
  pw-record --rate 16000 --channels 1 --format s16 "$out"
elif [[ $(uname) == Darwin ]]; then
  ffmpeg -loglevel error -f avfoundation -i :default -ac 1 -ar 16000 -sample_fmt s16 -y "$out"
else
  ffmpeg -loglevel error -f pulse -i default -ac 1 -ar 16000 -sample_fmt s16 -y "$out"
fi
