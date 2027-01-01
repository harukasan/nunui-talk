import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveTurn, NO_WORDS_WAIT_MS } from "../src/live/turn";
import { keywordsWith } from "../src/clients/stt/transcriber";
import type { EndDetectorFactory, Speech } from "../src/live/end-detector";

const REPLY = { transcript: "かぞえて", speech: "いち" };

// A detector that ends the speech when the test calls `speechEnded`.
function fakeDetector() {
  let onEnd = () => {};
  const detector = {
    append: vi.fn(),
    finish: vi.fn(async (): Promise<string | null> => null),
    hint: vi.fn(),
    words: vi.fn((): "some" | "none" | "unknown" => "some"),
    speeches: vi.fn((): Speech[] => []),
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
    reply: vi.fn(async (_transcript: string, _pcm: () => Uint8Array): Promise<object> => REPLY),
    replied: vi.fn((_reply: object) => {}),
    failed: vi.fn((_message: string) => {}),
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
    expect(options.reply.mock.calls[0][1]()).toEqual(new Uint8Array(160));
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

  describe("without words", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const IGNORED = { transcript: "", speech: "" };
    const quiet = (words: "some" | "none" | "unknown", reasons = ["no_words"]) => {
      const { options, vad } = setup();
      vad.detector.words.mockReturnValue(words);
      const heard = vi.fn();
      const ignore = vi.fn(async (reason: string) => (reasons.includes(reason) ? IGNORED : null));
      return { talk: new LiveTurn({ ...options, noWordsBytes: 100, ignore, heard }, vad.factory), options, vad, ignore, heard };
    };

    it("ends once the audio is long enough, without transcribing it", async () => {
      const { talk, options, vad, ignore, heard } = quiet("none");
      talk.audio(new Uint8Array(99));
      vi.advanceTimersByTime(NO_WORDS_WAIT_MS);
      talk.audio(new Uint8Array(1));
      vi.advanceTimersByTime(NO_WORDS_WAIT_MS - 1);
      talk.audio(new Uint8Array(1));
      expect(ignore).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      talk.audio(new Uint8Array(1));
      expect(await talk.done).toBe("no_words");
      expect(options.replied).toHaveBeenCalledWith(IGNORED);
      expect(options.reply).not.toHaveBeenCalled();
      expect(options.transcribe).not.toHaveBeenCalled();
      expect(vad.detector.finish).not.toHaveBeenCalled();
      expect(vad.detector.close).toHaveBeenCalledOnce();
      // The costs are there when ignore records the turn.
      expect(heard.mock.invocationCallOrder[0]).toBeLessThan(ignore.mock.invocationCallOrder[0]);
      expect(heard).toHaveBeenCalledOnce();
    });

    it("waits for words in audio that came at once when it connected late", async () => {
      const { talk, options, vad } = quiet("unknown");
      talk.audio(new Uint8Array(150));
      vi.advanceTimersByTime(NO_WORDS_WAIT_MS);
      vad.detector.words.mockReturnValue("none");
      talk.audio(new Uint8Array(1));
      vi.advanceTimersByTime(300);
      vad.detector.words.mockReturnValue("some");
      talk.audio(new Uint8Array(1));
      vi.advanceTimersByTime(NO_WORDS_WAIT_MS);
      talk.audio(new Uint8Array(1));
      await talk.end("tap");
      expect(options.replied).toHaveBeenCalledWith(REPLY);
    });

    it("goes on while words come, or when it is not known", async () => {
      for (const words of ["some", "unknown"] as const) {
        const { talk, options } = quiet(words);
        talk.audio(new Uint8Array(200));
        vi.advanceTimersByTime(NO_WORDS_WAIT_MS);
        talk.audio(new Uint8Array(1));
        await talk.end("tap");
        expect(options.replied).toHaveBeenCalledWith(REPLY);
      }
    });

    it("ignores the reasons it is told to, unless the detector failed", async () => {
      for (const [words, reply] of [["some", IGNORED], ["unknown", REPLY]] as const) {
        const { talk, options } = quiet(words, ["max"]);
        talk.audio(new Uint8Array(1000));
        expect(await talk.done).toBe("max");
        expect(options.replied).toHaveBeenCalledWith(reply);
      }
    });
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
    expect(ended.mock.calls).toEqual([["silence", expect.any(Function)]]);
    expect(ended.mock.calls[0][1]()).toEqual(new Uint8Array(10));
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

  it("gives the parts where somebody spoke, to tell whose voice it is", async () => {
    const vad = fakeDetector();
    // 2 bytes are 1 ms.
    const ended = vi.fn((_reason: string, speech: () => Uint8Array) => speech());
    const { options } = setup();
    const turn = new LiveTurn({ ...options, rate: 1000, ended }, vad.factory);
    turn.audio(Uint8Array.from({ length: 20 }, (_, i) => i));
    vad.detector.speeches.mockReturnValue([{ startMs: 1, endMs: 3 }, { startMs: 8 }]);
    vad.speechEnded();
    expect(ended).toHaveReturnedWith(new Uint8Array([2, 3, 4, 5, 16, 17, 18, 19]));
    await turn.done;
    // The whole speech is transcribed.
    expect(options.reply.mock.calls[0][1]()).toHaveLength(20);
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
