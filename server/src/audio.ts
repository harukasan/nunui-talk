// Parses a Content-Type such as `audio/pcm; rate=16000; channels=1`.
export function parseContentType(value: string | null): {
  type: string;
  params: Record<string, string>;
} {
  const [type, ...rest] = (value ?? "").split(";");
  const params: Record<string, string> = {};
  for (const part of rest) {
    const [key, val] = part.split("=");
    if (key && val) params[key.trim().toLowerCase()] = val.trim();
  }
  return { type: type.trim().toLowerCase(), params };
}

// Wraps 16-bit little-endian PCM in a WAV header.
export function pcmToWav(pcm: ArrayBuffer, rate: number, channels: number): ArrayBuffer {
  const header = new DataView(new ArrayBuffer(44));
  const ascii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) header.setUint8(offset + i, s.charCodeAt(i));
  };
  const blockAlign = channels * 2;
  ascii(0, "RIFF");
  header.setUint32(4, 36 + pcm.byteLength, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, channels, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * blockAlign, true);
  header.setUint16(32, blockAlign, true);
  header.setUint16(34, 16, true);
  ascii(36, "data");
  header.setUint32(40, pcm.byteLength, true);

  const wav = new Uint8Array(44 + pcm.byteLength);
  wav.set(new Uint8Array(header.buffer), 0);
  wav.set(new Uint8Array(pcm), 44);
  return wav.buffer;
}
