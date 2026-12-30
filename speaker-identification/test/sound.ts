// A made-up sound with the harmonics of a voice: no recording may be in the
// repository. test/fixtures/reference.json has what Kaldi and the native ONNX
// Runtime compute for it (model/reference.py).
export function sound(seconds = 2): Uint8Array {
  const n = 16000 * seconds;
  const samples = new Float64Array(n);
  let phase = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const t = i / 16000;
    phase += (2 * Math.PI * (140 + 20 * Math.sin(2 * Math.PI * 1.5 * t))) / 16000;
    for (let h = 1; h < 25; h++) {
      samples[i] += (Math.sin(h * phase) / h) * (1 + 0.5 * Math.sin(2 * Math.PI * (2 + (h % 3)) * t));
    }
    peak = Math.max(peak, Math.abs(samples[i]));
  }
  return new Uint8Array(Int16Array.from(samples, (s) => Math.round((s / peak) * 16000)).buffer);
}

export function silence(seconds: number): Uint8Array {
  return new Uint8Array(16000 * seconds * 2);
}

export function joined(...parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
