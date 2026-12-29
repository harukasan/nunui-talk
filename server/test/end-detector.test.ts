import { beforeEach, describe, expect, it, vi } from "vitest";

// A Realtime API socket that the test sends events from.
class FakeSocket {
  sent: { type: string }[] = [];
  private listeners: ((event: { data: string }) => void)[] = [];
  addEventListener(type: string, listener: (event: { data: string }) => void) {
    if (type === "message") this.listeners.push(listener);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {}
  event(message: object) {
    for (const listener of this.listeners) listener({ data: JSON.stringify(message) });
  }
}

let socket: FakeSocket;
vi.mock("../src/clients/stt/realtime", async (original) => ({
  ...(await original<typeof import("../src/clients/stt/realtime")>()),
  connect: vi.fn(async () => socket),
}));

const { realtimeEndDetector, vadOptionsFrom } = await import("../src/live/end-detector");

const VAD = { silenceMs: 800, threshold: 0.6, prefixMs: 500, noiseReduction: "near_field" } as const;

async function setup() {
  // Finishes at once, as LiveTurn does when the speech ends.
  const onEnd = vi.fn(() => void detector.finish());
  const detector = realtimeEndDetector("key", VAD, { model: "gpt-transcribe" })(16000, onEnd);
  // Lets connect() resolve.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { detector, onEnd };
}

function item(id: string, transcript: string) {
  socket.event({ type: "input_audio_buffer.speech_started" });
  socket.event({ type: "input_audio_buffer.speech_stopped" });
  socket.event({ type: "input_audio_buffer.committed", item_id: id });
  socket.event({ type: "conversation.item.input_audio_transcription.completed", item_id: id, transcript });
}

describe("realtimeEndDetector", () => {
  beforeEach(() => {
    socket = new FakeSocket();
  });

  it("sets up the VAD with the threshold and noise reduction", async () => {
    await setup();
    const update = socket.sent[0] as unknown as { session: { audio: { input: Record<string, unknown> } } };
    expect(update.session.audio.input.noise_reduction).toEqual({ type: "near_field" });
    expect(update.session.audio.input.turn_detection).toEqual({
      type: "server_vad",
      silence_duration_ms: 800,
      threshold: 0.6,
      prefix_padding_ms: 500,
    });
  });

  it("ends with the transcript once the speaker stops", async () => {
    const { detector, onEnd } = await setup();
    item("a", "こんにちは");
    expect(onEnd).toHaveBeenCalledOnce();
    expect(await detector.finish()).toBe("こんにちは");
  });

  it("does not end on the start chime alone", async () => {
    const { detector, onEnd } = await setup();
    item("chime", "");
    expect(onEnd).not.toHaveBeenCalled();
    item("a", "じゃんけん");
    expect(onEnd).toHaveBeenCalled();
    expect(await detector.finish()).toBe("じゃんけん");
  });

  it("waits while the speaker goes on after a pause", async () => {
    const { detector, onEnd } = await setup();
    socket.event({ type: "input_audio_buffer.speech_started" });
    socket.event({ type: "input_audio_buffer.speech_stopped" });
    socket.event({ type: "input_audio_buffer.committed", item_id: "a" });
    socket.event({ type: "input_audio_buffer.speech_started" });
    socket.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "あのね、" });
    expect(onEnd).not.toHaveBeenCalled();
    socket.event({ type: "input_audio_buffer.speech_stopped" });
    socket.event({ type: "input_audio_buffer.committed", item_id: "b" });
    socket.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "b", transcript: "ひかって" });
    expect(onEnd).toHaveBeenCalled();
    expect(await detector.finish()).toBe("あのね、ひかって");
  });

  it("keeps the items in the order they were said", async () => {
    const { detector, onEnd } = await setup();
    socket.event({ type: "input_audio_buffer.speech_started" });
    socket.event({ type: "input_audio_buffer.committed", item_id: "a" });
    socket.event({ type: "input_audio_buffer.speech_started" });
    socket.event({ type: "input_audio_buffer.committed", item_id: "b" });
    socket.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "b", transcript: "ひかって" });
    expect(onEnd).not.toHaveBeenCalled();
    socket.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "あかく" });
    expect(await detector.finish()).toBe("あかくひかって");
  });

  it("commits the speech when the device ends it, and joins it to the items before", async () => {
    const { detector } = await setup();
    item("chime", "");
    socket.event({ type: "input_audio_buffer.speech_started" });
    const transcript = detector.finish();
    expect(socket.sent.at(-1)).toEqual({ type: "input_audio_buffer.commit" });
    socket.event({ type: "input_audio_buffer.committed", item_id: "a" });
    socket.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "ぱー" });
    expect(await transcript).toBe("ぱー");
  });

  it("ends with nothing when the device ends it after only the chime", async () => {
    const { detector } = await setup();
    item("chime", "");
    expect(await detector.finish()).toBe("");
  });
});

describe("vadOptionsFrom", () => {
  beforeEach(() => {
    socket = new FakeSocket();
  });

  const read = (threshold: string, noise: string) =>
    vadOptionsFrom({ LIVE_SILENCE_MS: "800", LIVE_VAD_THRESHOLD: threshold, LIVE_NOISE_REDUCTION: noise });

  it("takes the threshold and the noise reduction", () => {
    expect(read("0.6", "near_field")).toEqual({ silenceMs: 800, threshold: 0.6, prefixMs: null, noiseReduction: "near_field" });
    expect(read("0", "far_field")).toEqual({ silenceMs: 800, threshold: 0, prefixMs: null, noiseReduction: "far_field" });
    expect(read("1", "")).toEqual({ silenceMs: 800, threshold: 1, prefixMs: null, noiseReduction: null });
  });

  it("leaves empty values to the API's default", () => {
    expect(read("", "")).toEqual({ silenceMs: 800, threshold: null, prefixMs: null, noiseReduction: null });
    expect(vadOptionsFrom({ LIVE_SILENCE_MS: "800" })).toEqual({ silenceMs: 800, threshold: null, prefixMs: null, noiseReduction: null });
  });

  it("warns about bad values and leaves them to the API's default", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const bad of ["0,6", "1.1", "-0.1", "abc", "Infinity"]) {
      expect(read(bad, "near_field").threshold).toBeNull();
    }
    expect(read("0.6", "near-field").noiseReduction).toBeNull();
    expect(warn).toHaveBeenCalledTimes(6);
    warn.mockRestore();
  });

  it("takes a threshold given as a JSON number", () => {
    expect(vadOptionsFrom({ LIVE_SILENCE_MS: 800, LIVE_VAD_THRESHOLD: 0.6, LIVE_NOISE_REDUCTION: "near_field" })).toEqual({
      silenceMs: 800,
      threshold: 0.6,
      prefixMs: null,
      noiseReduction: "near_field",
    });
  });

  it("warns about values of other types without throwing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const bad of [1.5, Number.NaN, true, {}, ["0.6"]]) {
      expect(vadOptionsFrom({ LIVE_SILENCE_MS: "800", LIVE_VAD_THRESHOLD: bad }).threshold).toBeNull();
    }
    for (const bad of [1, true, { type: "near_field" }, ["near_field"]]) {
      expect(vadOptionsFrom({ LIVE_SILENCE_MS: "800", LIVE_NOISE_REDUCTION: bad }).noiseReduction).toBeNull();
    }
    expect(warn).toHaveBeenCalledTimes(9);
    warn.mockRestore();
  });

  it("takes the prefix as an integer of ms", () => {
    const prefix = (value: unknown) => vadOptionsFrom({ LIVE_SILENCE_MS: "800", LIVE_VAD_PREFIX_MS: value }).prefixMs;
    expect(prefix("500")).toBe(500);
    expect(prefix(500)).toBe(500);
    expect(prefix("0")).toBe(0);
    expect(prefix(" 500 ")).toBe(500);
    expect(prefix("799")).toBe(799);
    expect(prefix("")).toBeNull();
    expect(prefix(undefined)).toBeNull();
  });

  it("takes a prefix up to 2000ms, shorter than the silence", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const prefix = (silence: string, value: string) =>
      vadOptionsFrom({ LIVE_SILENCE_MS: silence, LIVE_VAD_PREFIX_MS: value }).prefixMs;
    expect(prefix("3000", "2000")).toBe(2000);
    expect(prefix("3000", "2001")).toBeNull();
    expect(prefix("800", "800")).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("warns about a bad prefix and leaves it to the API's default", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const bad of ["500ms", "-1", "2001", "0.5", true, {}]) {
      expect(vadOptionsFrom({ LIVE_SILENCE_MS: "800", LIVE_VAD_PREFIX_MS: bad }).prefixMs).toBeNull();
    }
    expect(warn).toHaveBeenCalledTimes(6);
    warn.mockRestore();
  });

  it("sends no threshold and no noise reduction for the defaults", async () => {
    const detector = realtimeEndDetector("key", read("", ""), null)(16000, () => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    const update = socket.sent[0] as unknown as { session: { audio: { input: Record<string, unknown> } } };
    expect(update.session.audio.input.noise_reduction).toBeNull();
    expect(update.session.audio.input.turn_detection).toEqual({ type: "server_vad", silence_duration_ms: 800 });
    detector.close();
  });

  it("sends far_field and a threshold of 0", async () => {
    const detector = realtimeEndDetector("key", read("0", "far_field"), null)(16000, () => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    const update = socket.sent[0] as unknown as { session: { audio: { input: Record<string, unknown> } } };
    expect(update.session.audio.input.noise_reduction).toEqual({ type: "far_field" });
    expect(update.session.audio.input.turn_detection).toEqual({ type: "server_vad", silence_duration_ms: 800, threshold: 0 });
    detector.close();
  });
});
