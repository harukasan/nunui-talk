import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BINS, fbank } from "../src/fbank";
import { DIMENSIONS } from "../src/model";
import { speechIn } from "../src/speech";
import reference from "./fixtures/reference.json";
import { joined, silence, sound } from "./sound";

const identification = exports.default;
const similarity = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from(a).reduce((sum, v, i) => sum + v * b[i], 0);

describe("fbank", () => {
  it("computes the features as Kaldi does", () => {
    const features = fbank(speechIn(sound())!);
    expect(features.length / BINS).toBe(reference.frames);
    for (const [frame, expected] of Object.entries(reference.features)) {
      const from = Number(frame) * BINS;
      for (const [bin, value] of expected.entries()) expect(features[from + bin]).toBeCloseTo(value, 1);
    }
  });

  it("has no frame for less than one window", () => {
    expect(fbank(new Float32Array(399))).toHaveLength(0);
  });
});

describe("speechIn", () => {
  it("leaves out the silence around the speech", () => {
    expect(speechIn(joined(silence(1), sound(), silence(1)))).toEqual(speechIn(sound()));
  });

  it("reads PCM that starts in the middle of its buffer", () => {
    const shifted = new Uint8Array(sound().length + 1);
    shifted.set(sound(), 1);
    expect(speechIn(shifted.subarray(1))).toEqual(speechIn(sound()));
  });

  it("takes at most 10 seconds", () => {
    expect(speechIn(sound(12))).toHaveLength(160000);
  });

  it("is null for no speech, or too little", () => {
    expect(speechIn(new Uint8Array(0))).toBeNull();
    expect(speechIn(silence(2))).toBeNull();
    expect(speechIn(sound().subarray(0, 8000))).toBeNull();
  });
});

describe("voice", () => {
  it("describes the voice as the model does outside Workers", async () => {
    await identification.warm();
    const voice = (await identification.voice(sound()))!;
    expect(voice).toHaveLength(DIMENSIONS);
    expect(similarity(voice, voice)).toBeCloseTo(1, 4);
    expect(similarity(voice, reference.voice)).toBeGreaterThan(0.995);
  });

  it("is null when the speech is too short", async () => {
    expect(await identification.voice(silence(1))).toBeNull();
  });

  it("answers nothing over HTTP", async () => {
    expect((await identification.fetch("https://identification.example.com/")).status).toBe(404);
  });
});
