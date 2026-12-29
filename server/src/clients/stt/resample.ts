// Resamples 16-bit little-endian mono PCM that arrives in chunks, with linear
// interpolation. Chunks may split a sample in the middle.
export class PcmResampler {
  private carry: number | null = null; // the first byte of a split sample
  private prev: number | null = null; // the last sample of the previous chunk
  // The next output position, in input samples from the chunk start, kept as
  // pos / outRate so that it does not drift with floating point errors.
  private pos = 0;

  constructor(
    private readonly inRate: number,
    private readonly outRate: number,
  ) {}

  push(chunk: Uint8Array): Int16Array {
    let bytes = chunk;
    if (this.carry !== null) {
      bytes = new Uint8Array(chunk.byteLength + 1);
      bytes[0] = this.carry;
      bytes.set(chunk, 1);
      this.carry = null;
    }
    if (bytes.byteLength % 2 === 1) {
      this.carry = bytes[bytes.byteLength - 1];
      bytes = bytes.subarray(0, bytes.byteLength - 1);
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = bytes.byteLength / 2;
    if (n === 0) return new Int16Array(0);
    const sample = (i: number) => (i < 0 ? (this.prev as number) : view.getInt16(i * 2, true));

    const out: number[] = [];
    // Index -1 is the last sample of the previous chunk.
    while (true) {
      const i = Math.floor(this.pos / this.outRate);
      if (i + 1 > n - 1) break;
      const a = sample(i);
      const b = sample(i + 1);
      out.push(Math.round(a + ((b - a) * (this.pos - i * this.outRate)) / this.outRate));
      this.pos += this.inRate;
    }
    this.pos -= n * this.outRate;
    this.prev = sample(n - 1);
    return Int16Array.from(out);
  }
}
