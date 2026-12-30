// The input of the model: log mel filter bank energies as Kaldi computes them
// (25ms Povey windows every 10ms, 80 bins, no dither), less their mean over
// time. The model was trained on these, and voices compare only when they went
// through the same computation.

export const SAMPLE_RATE = 16000;
export const BINS = 80;
const WINDOW = 400;
const SHIFT = 160;
const FFT = 512;
const LOW_HZ = 20;
const PREEMPHASIS = 0.97;
// Kaldi's floor, the epsilon of a 32-bit float.
const FLOOR = 1.1920928955078125e-7;

const povey = Float64Array.from({ length: WINDOW }, (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1))) ** 0.85);
const mel = (hz: number) => 1127 * Math.log(1 + hz / 700);

// For each bin, its first FFT bin and the weights from there.
const filters = Array.from({ length: BINS }, (_, bin) => {
  const low = mel(LOW_HZ);
  const step = (mel(SAMPLE_RATE / 2) - low) / (BINS + 1);
  const left = low + bin * step;
  const weights: number[] = [];
  let first = 0;
  for (let i = 0; i < FFT / 2; i++) {
    const m = mel((i * SAMPLE_RATE) / FFT);
    if (m <= left || m >= left + 2 * step) continue;
    if (weights.length === 0) first = i;
    weights.push(m <= left + step ? (m - left) / step : (left + 2 * step - m) / step);
  }
  return { first, weights };
});

const cos = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT));
const sin = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT));

// An in-place FFT of FFT points.
function fft(re: Float64Array, im: Float64Array): void {
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= FFT; size *= 2) {
    const half = size / 2;
    const step = FFT / size;
    for (let start = 0; start < FFT; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const r = re[b] * cos[k * step] - im[b] * sin[k * step];
        const i = re[b] * sin[k * step] + im[b] * cos[k * step];
        re[b] = re[a] - r;
        im[b] = im[a] - i;
        re[a] += r;
        im[a] += i;
      }
    }
  }
}

// The features of samples from -1 to 1, frame after frame, BINS each. Empty
// when they are shorter than one window.
export function fbank(samples: Float32Array): Float32Array {
  const frames = samples.length < WINDOW ? 0 : 1 + Math.floor((samples.length - WINDOW) / SHIFT);
  const features = new Float32Array(frames * BINS);
  const sums = new Float64Array(BINS);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * SHIFT;
    let mean = 0;
    for (let i = 0; i < WINDOW; i++) mean += samples[start + i];
    mean /= WINDOW;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < WINDOW; i++) {
      const before = samples[start + Math.max(i - 1, 0)] - mean;
      re[i] = (samples[start + i] - mean - PREEMPHASIS * before) * povey[i];
    }
    fft(re, im);
    for (let bin = 0; bin < BINS; bin++) {
      const { first, weights } = filters[bin];
      let energy = 0;
      for (let k = 0; k < weights.length; k++) energy += weights[k] * (re[first + k] ** 2 + im[first + k] ** 2);
      const value = Math.log(Math.max(energy, FLOOR));
      features[frame * BINS + bin] = value;
      sums[bin] += value;
    }
  }
  for (let i = 0; i < features.length; i++) features[i] -= sums[i % BINS] / frames;
  return features;
}
