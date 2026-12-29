import { describe, expect, it } from "vitest";
import { PcmResampler } from "../src/clients/stt/resample";

const pcm = (samples: number[]) => new Uint8Array(Int16Array.from(samples).buffer);

describe("PcmResampler", () => {
  it("makes 3 samples out of 2 for 16kHz to 24kHz", () => {
    const out = new PcmResampler(16000, 24000).push(pcm([0, 300, 600, 900, 1200]));
    expect([...out]).toEqual([0, 200, 400, 600, 800, 1000]);
  });

  it("gives the same result when the input is split, even in the middle of a sample", () => {
    const input = pcm(Array.from({ length: 100 }, (_, i) => i * 30 - 1500));
    const whole = [...new PcmResampler(16000, 24000).push(input)];
    const resampler = new PcmResampler(16000, 24000);
    const split: number[] = [];
    for (const [from, to] of [[0, 7], [7, 64], [64, 65], [65, 200]]) {
      split.push(...resampler.push(input.subarray(from, to)));
    }
    expect(split).toEqual(whole);
    expect(whole.length).toBeGreaterThanOrEqual(148);
  });
});
