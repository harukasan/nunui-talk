import { describe, expect, it, vi } from "vitest";
import { bufferedTranscriber } from "../src/stt/buffered";
import { AudioTooLarge } from "../src/stt/transcriber";
import { Timings } from "../src/timing";

const stream = (...chunks: number[][]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Uint8Array.from(chunk));
      controller.close();
    },
  });

describe("bufferedTranscriber", () => {
  it("joins the chunks into one WAV file and transcribes it", async () => {
    const transcribe = vi.fn(async (_audio: ArrayBuffer) => "81かける9は");
    const timings = new Timings();
    const text = await bufferedTranscriber(transcribe)(stream([1, 2, 3], [4]), 16000, 100, timings);

    expect(text).toBe("81かける9は");
    const wav = new Uint8Array(transcribe.mock.calls[0][0]);
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(16000);
    expect([...wav.subarray(44)]).toEqual([1, 2, 3, 4]);
    expect(Object.keys(timings.toJSON())).toEqual(["upload", "stt"]);
  });

  it("returns an empty transcript for an empty body without calling the API", async () => {
    const transcribe = vi.fn(async () => "x");
    expect(await bufferedTranscriber(transcribe)(stream(), 16000, 100, new Timings())).toBe("");
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("stops reading when the audio is too large", async () => {
    const transcribe = vi.fn(async () => "x");
    await expect(bufferedTranscriber(transcribe)(stream([1, 2], [3, 4]), 16000, 3, new Timings())).rejects.toBeInstanceOf(
      AudioTooLarge,
    );
    expect(transcribe).not.toHaveBeenCalled();
  });
});
