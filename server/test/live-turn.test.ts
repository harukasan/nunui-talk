import { describe, expect, it, vi } from "vitest";
import { LiveTurn } from "../src/live/turn";
import { keywordsWith } from "../src/clients/stt/transcriber";
import type { EndDetectorFactory } from "../src/live/end-detector";

const REPLY = { transcript: "かぞえて", speech: "いち" };

// A detector that ends the speech when the test calls `speechEnded`.
function fakeDetector() {
  let onEnd = () => {};
  const detector = {
    append: vi.fn(),
    finish: vi.fn(async (): Promise<string | null> => null),
    hint: vi.fn(),
    close: vi.fn(),
  };
  const factory = vi.fn<EndDetectorFactory>((_rate, end) => {
    onEnd = end;
    return detector;
  });
  return { factory, detector, speechEnded: () => onEnd() };
}

function setup(maxBytes = 1000) {
  const vad = fakeDetector();
  const options = {
    rate: 16000,
    maxBytes,
    transcribe: vi.fn(async (_wav: ArrayBuffer) => "かぞえて"),
    reply: vi.fn(async (_transcript: string): Promise<object> => REPLY),
    replied: vi.fn((_reply: object) => {}),
    failed: vi.fn((_message: string) => {}),
  };
  return { talk: new LiveTurn(options, vad.factory), options, vad };
}

describe("LiveTurn", () => {
  it("gives the PCM of a speech in which words were heard, before the reply", async () => {
    const { options, vad } = setup();
    const spoken = vi.fn((_pcm: Uint8Array) => {});
    const say = async (heard: string) => {
      options.transcribe.mockResolvedValue(heard);
      const turn = new LiveTurn({ ...options, spoken }, vad.factory);
      turn.audio(new Uint8Array([1, 2]));
      turn.audio(new Uint8Array([3, 4]));
      await turn.end("tap");
    };
    await say(" ");
    expect(spoken).not.toHaveBeenCalled();
    await say("かぞえて");
    expect(spoken.mock.calls).toEqual([[new Uint8Array([1, 2, 3, 4])]]);
    expect(spoken.mock.invocationCallOrder[0]).toBeLessThan(options.reply.mock.invocationCallOrder.at(-1)!);
  });

  it("passes the audio to the detector and replies when the speech ends", async () => {
    const { talk, options, vad } = setup();
    talk.audio(new Uint8Array(100));
    talk.audio(new Uint8Array(60));
    expect(vad.detector.append).toHaveBeenCalledTimes(2);
    vad.speechEnded();
    expect(await talk.done).toBe("silence");
    const wav = options.transcribe.mock.calls[0][0];
    expect(wav.byteLength).toBe(44 + 160);
    expect(options.reply).toHaveBeenCalledWith("かぞえて");
    expect(options.replied).toHaveBeenCalledWith(REPLY);
    expect(vad.detector.close).toHaveBeenCalled();
  });

  it("replies once, however many times the turn ends", async () => {
    const { talk, options, vad } = setup();
    talk.audio(new Uint8Array(10));
    void talk.end("tap");
    vad.speechEnded();
    expect(await talk.done).toBe("tap");
    expect(options.replied).toHaveBeenCalledTimes(1);
  });

  it("ignores audio after the end", async () => {
    const { talk, options } = setup();
    talk.audio(new Uint8Array(10));
    void talk.end("tap");
    talk.audio(new Uint8Array(10));
    await talk.done;
    expect(options.transcribe.mock.calls[0][0].byteLength).toBe(44 + 10);
  });

  it("ends at the size limit", async () => {
    const { talk } = setup(100);
    talk.audio(new Uint8Array(60));
    talk.audio(new Uint8Array(60));
    expect(await talk.done).toBe("max");
  });

  it("passes an empty transcript when nothing was said", async () => {
    const { talk, options } = setup();
    options.transcribe.mockResolvedValue("  ");
    talk.audio(new Uint8Array(10));
    await talk.end("tap");
    expect(options.reply).toHaveBeenCalledWith("");
  });

  it("does not transcribe an empty recording", async () => {
    const { talk, options } = setup();
    await talk.end("tap");
    expect(options.transcribe).not.toHaveBeenCalled();
    expect(options.reply).toHaveBeenCalledWith("");
  });

  it("gives the error to failed in place of the reply", async () => {
    const { talk, options } = setup();
    options.reply.mockRejectedValue(new Error("LLM is down"));
    talk.audio(new Uint8Array(10));
    await talk.end("tap");
    expect(options.failed).toHaveBeenCalledWith("LLM is down");
    expect(options.replied).not.toHaveBeenCalled();
  });

  it("tells once why the turn ended, before the transcription", async () => {
    const vad = fakeDetector();
    const ended = vi.fn();
    const { options } = setup();
    const turn = new LiveTurn({ ...options, ended }, vad.factory);
    turn.audio(new Uint8Array(10));
    vad.speechEnded();
    void turn.end("tap");
    expect(ended.mock.calls).toEqual([["silence"]]);
    expect(options.transcribe).not.toHaveBeenCalled();
    await turn.done;
  });

  it("uses the detector's transcript without transcribing the recording", async () => {
    const { talk, options, vad } = setup();
    vad.detector.finish.mockResolvedValue("ちゃいむ");
    talk.audio(new Uint8Array(10));
    vad.speechEnded();
    await talk.done;
    expect(options.transcribe).not.toHaveBeenCalled();
    expect(options.reply).toHaveBeenCalledWith("ちゃいむ");
  });

  it("gives the hinted words to the detector and to the transcription", async () => {
    const { talk, options, vad } = setup();
    talk.hint(["ぐー", "ちょき"]);
    // The detector opens with the first audio, and gets the words then.
    talk.audio(new Uint8Array(10));
    expect(vad.detector.hint).toHaveBeenCalledWith(["ぐー", "ちょき"]);
    await talk.end("tap");
    expect(options.transcribe).toHaveBeenCalledWith(expect.any(ArrayBuffer), ["ぐー", "ちょき"]);
  });

  it("replies to a text without opening the detector", async () => {
    const { talk, options, vad } = setup();
    talk.said("じゃんけん");
    expect(await talk.done).toBe("text");
    expect(vad.factory).not.toHaveBeenCalled();
    expect(options.transcribe).not.toHaveBeenCalled();
  });

  it("ignores a hint after the turn has ended", async () => {
    const { talk, vad } = setup();
    await talk.end("tap");
    talk.hint(["ぐー"]);
    expect(vad.detector.hint).not.toHaveBeenCalled();
  });

  it("does not reply after the device went away", async () => {
    const { talk, options, vad } = setup();
    talk.audio(new Uint8Array(10));
    talk.abort();
    vad.speechEnded();
    expect(await talk.done).toBe("closed");
    expect(options.replied).not.toHaveBeenCalled();
    expect(vad.detector.close).toHaveBeenCalled();
  });
});

describe("keywordsWith", () => {
  it("adds the words once, without sentences", () => {
    expect(keywordsWith(["ぬい", "くま", "あ".repeat(21)])).toEqual(["ぬい", "くま"]);
  });
});
