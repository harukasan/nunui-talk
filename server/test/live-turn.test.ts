import { describe, expect, it, vi } from "vitest";
import { LiveTurn } from "../src/live/turn";
import { keywordsWith } from "../src/stt/transcriber";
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
    reply: vi.fn(async (_transcript: string, _send: (message: object) => void): Promise<object> => REPLY),
    send: vi.fn((_message: object, _last: boolean) => {}),
  };
  return { talk: new LiveTurn(options, vad.factory), options, vad };
}

describe("LiveTurn", () => {
  it("passes the audio to the detector and replies when the speech ends", async () => {
    const { talk, options, vad } = setup();
    talk.audio(new Uint8Array(100));
    talk.audio(new Uint8Array(60));
    expect(vad.detector.append).toHaveBeenCalledTimes(2);
    vad.speechEnded();
    expect(await talk.done).toBe("silence");
    const wav = options.transcribe.mock.calls[0][0];
    expect(wav.byteLength).toBe(44 + 160);
    expect(options.reply).toHaveBeenCalledWith("かぞえて", expect.any(Function));
    expect(options.send.mock.calls[0][0]).toEqual(REPLY);
    expect(vad.detector.close).toHaveBeenCalled();
  });

  it("sends the messages that the reply sends before it", async () => {
    const { talk, options } = setup();
    options.reply.mockImplementation(async (_transcript, send) => {
      send({ partial: true });
      return REPLY;
    });
    talk.audio(new Uint8Array(10));
    await talk.end("tap");
    expect(options.send.mock.calls.map(([message, last]) => [message, last])).toEqual([
      [{ partial: true }, false],
      [REPLY, true],
    ]);
  });

  it("replies once, however many times the turn ends", async () => {
    const { talk, options, vad } = setup();
    talk.audio(new Uint8Array(10));
    void talk.end("tap");
    vad.speechEnded();
    expect(await talk.done).toBe("tap");
    expect(options.send).toHaveBeenCalledTimes(1);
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
    expect(options.reply).toHaveBeenCalledWith("", expect.any(Function));
  });

  it("does not transcribe an empty recording", async () => {
    const { talk, options } = setup();
    await talk.end("tap");
    expect(options.transcribe).not.toHaveBeenCalled();
    expect(options.reply).toHaveBeenCalledWith("", expect.any(Function));
  });

  it("sends an error when the reply fails", async () => {
    const { talk, options } = setup();
    options.reply.mockRejectedValue(new Error("LLM is down"));
    talk.audio(new Uint8Array(10));
    await talk.end("tap");
    expect(options.send.mock.calls[0][0]).toEqual({ error: "LLM is down" });
  });

  it("gives the error to failed in place of the last message", async () => {
    const { options } = setup();
    const failed = vi.fn();
    const turn = new LiveTurn({ ...options, failed }, fakeDetector().factory);
    options.reply.mockRejectedValue(new Error("LLM is down"));
    turn.audio(new Uint8Array(10));
    await turn.end("tap");
    expect(failed).toHaveBeenCalledWith("LLM is down");
    expect(options.send).not.toHaveBeenCalled();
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
    expect(options.reply).toHaveBeenCalledWith("ちゃいむ", expect.any(Function));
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
    expect(options.send).not.toHaveBeenCalled();
    expect(vad.detector.close).toHaveBeenCalled();
  });
});

describe("keywordsWith", () => {
  it("adds the words once, without sentences", () => {
    expect(keywordsWith(["ぬい", "くま", "あ".repeat(21)])).toEqual(["ぬい", "くま"]);
  });
});
