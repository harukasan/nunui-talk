import { SAMPLE_RATE } from "./fbank";

// 20ms, the piece in which the loudness is measured.
const PIECE = SAMPLE_RATE / 50;
// Quieter than this part of the loudest piece is not speech.
const QUIET = 0.05;
// Shorter speech tells too little about the voice.
const MIN_SAMPLES = SAMPLE_RATE / 2;
// Longer speech tells little more, and takes more memory and time.
const MAX_SAMPLES = SAMPLE_RATE * 10;

// The speech in 16-bit little-endian PCM, without the silence before and after
// it and at one loudness, or null when there is too little of it.
export function speechIn(pcm: Uint8Array): Float32Array | null {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const pieces = Math.floor(pcm.byteLength / 2 / PIECE);
  const loudness = new Float64Array(pieces);
  let loudest = 0;
  for (let p = 0; p < pieces; p++) {
    let sum = 0;
    for (let i = 0; i < PIECE; i++) sum += view.getInt16((p * PIECE + i) * 2, true) ** 2;
    loudness[p] = Math.sqrt(sum / PIECE);
    loudest = Math.max(loudest, loudness[p]);
  }
  if (loudest === 0) return null;
  const first = loudness.findIndex((l) => l > loudest * QUIET);
  const last = loudness.findLastIndex((l) => l > loudest * QUIET);
  const length = Math.min((last + 1 - first) * PIECE, MAX_SAMPLES);
  if (length < MIN_SAMPLES) return null;
  const samples = new Float32Array(length);
  let peak = 0;
  for (let i = 0; i < length; i++) {
    samples[i] = view.getInt16((first * PIECE + i) * 2, true);
    peak = Math.max(peak, Math.abs(samples[i]));
  }
  for (let i = 0; i < length; i++) samples[i] *= 0.5 / peak;
  return samples;
}
