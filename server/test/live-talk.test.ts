import { describe, expect, it, vi } from "vitest";
import { LiveTalk, NOT_HEARD } from "../src/live-talk";
import type { TalkResponse } from "../src/schema";
import type { EndDetectorFactory } from "../src/vad";

const REPLY: TalkResponse = { transcript: "かぞえて", speech: "いち", code: "puts(1)", seconds: 1, stop: false };

// A detector that ends the speech when the test calls `speechEnded`.
function fakeDetector() {
  let onEnd = () => {};
  const detector = { append: vi.fn(), finish: vi.fn(async (): Promise<string | null> => null), close: vi.fn() };
  const factory: EndDetectorFactory = (_rate, end) => {
    onEnd = end;
    return detector;
  };
  return { factory, detector, speechEnded: () => onEnd() };
}

function setup(maxBytes = 1000) {
  const vad = fakeDetector();
  const options = {
    rate: 16000,
    maxBytes,
    transcribe: vi.fn(async (_wav: ArrayBuffer) => "かぞえて"),
    respond: vi.fn(async (_transcript: string, _onSpeech: (speech: string) => void) => REPLY),
    send: vi.fn((_message: string, _last: boolean) => {}),
  };
  return { talk: new LiveTalk(options, vad.factory), options, vad };
}

describe("LiveTalk", () => {
  it("passes the audio to the detector and replies when the speech ends", async () => {
    const { talk, options, vad } = setup();
    talk.audio(new Uint8Array(100));
    talk.audio(new Uint8Array(60));
    expect(vad.detector.append).toHaveBeenCalledTimes(2);
    vad.speechEnded();
    expect(await talk.done).toBe("silence");
    const wav = options.transcribe.mock.calls[0][0];
    expect(wav.byteLength).toBe(44 + 160);
    expect(options.respond).toHaveBeenCalledWith("かぞえて", expect.any(Function));
    expect(JSON.parse(options.send.mock.calls[0][0])).toEqual(REPLY);
    expect(vad.detector.close).toHaveBeenCalled();
  });

  it("sends the speech first when the LLM has written it", async () => {
    const { talk, options } = setup();
    options.respond.mockImplementation(async (_transcript, onSpeech) => {
      onSpeech("いち");
      return REPLY;
    });
    talk.audio(new Uint8Array(10));
    await talk.end("tap");
    expect(options.send.mock.calls.map(([message, last]) => [JSON.parse(message), last])).toEqual([
      [{ partial: true, speech: "いち" }, false],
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

  it("says it did not hear without calling the LLM when nothing was said", async () => {
    const { talk, options } = setup();
    options.transcribe.mockResolvedValue("  ");
    talk.audio(new Uint8Array(10));
    await talk.end("tap");
    expect(options.respond).not.toHaveBeenCalled();
    expect(JSON.parse(options.send.mock.calls[0][0])).toMatchObject({ speech: NOT_HEARD, code: null });
  });

  it("does not transcribe an empty recording", async () => {
    const { talk, options } = setup();
    await talk.end("tap");
    expect(options.transcribe).not.toHaveBeenCalled();
    expect(JSON.parse(options.send.mock.calls[0][0])).toMatchObject({ speech: NOT_HEARD });
  });

  it("sends an error when the reply fails", async () => {
    const { talk, options } = setup();
    options.respond.mockRejectedValue(new Error("LLM is down"));
    talk.audio(new Uint8Array(10));
    await talk.end("tap");
    expect(JSON.parse(options.send.mock.calls[0][0])).toEqual({ error: "LLM is down" });
  });

  it("uses the detector's transcript without transcribing the recording", async () => {
    const { talk, options, vad } = setup();
    vad.detector.finish.mockResolvedValue("ちゃいむ");
    talk.audio(new Uint8Array(10));
    vad.speechEnded();
    await talk.done;
    expect(options.transcribe).not.toHaveBeenCalled();
    expect(options.respond).toHaveBeenCalledWith("ちゃいむ", expect.any(Function));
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
