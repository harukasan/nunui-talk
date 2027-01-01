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
  connect: vi.fn(async () => connecting()),
}));
let connecting: () => FakeSocket;

const { QuietMeter, realtimeEndDetector, vadOptionsFrom } = await import("../src/live/end-detector");

const VAD = { silenceMs: 800, threshold: 0.6, prefixMs: 500, noiseReduction: null } as const;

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
    connecting = () => socket;
  });

  it("sets up the VAD with the threshold", async () => {
    await setup();
    const update = socket.sent[0] as unknown as { session: { audio: { input: Record<string, unknown> } } };
    expect(update.session.audio.input.noise_reduction).toBeNull();
    expect(update.session.audio.input.transcription).toEqual({ model: "gpt-transcribe", languages: ["ja"], keywords: ["ぬい"] });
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

  it("tells whether words were heard", async () => {
    const { detector } = await setup();
    expect(detector.words()).toBe("none");
    socket.event({ type: "input_audio_buffer.speech_started" });
    expect(detector.words()).toBe("some");
    socket.event({ type: "input_audio_buffer.speech_stopped" });
    socket.event({ type: "input_audio_buffer.committed", item_id: "chime" });
    expect(detector.words()).toBe("some");
    socket.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "chime", transcript: " " });
    expect(detector.words()).toBe("none");
    item("a", "ひかって");
    expect(detector.words()).toBe("some");
  });

  it("does not know of words before it connects or after an error", async () => {
    const early = realtimeEndDetector("key", VAD, { model: "gpt-transcribe" })(16000, () => {});
    expect(early.words()).toBe("unknown");
    const { detector } = await setup();
    socket.event({ type: "error", error: { message: "bad session" } });
    expect(detector.words()).toBe("unknown");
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

  it("tells where somebody spoke, without the silence that the API counts in", async () => {
    const { detector } = await setup();
    expect(detector.speeches()).toEqual([]);
    socket.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 1000 });
    socket.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 3000 });
    socket.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 4000 });
    expect(detector.speeches()).toEqual([{ startMs: 1200, endMs: 2400 }, { startMs: 4200 }]);
    // What comes after the session is lost is not heard, so none of it counts.
    socket.event({ type: "error", error: { message: "lost" } });
    expect(detector.speeches()).toEqual([]);
  });

  it("takes nothing off a speech at the very beginning, whose prefix is cut short", async () => {
    const { detector } = await setup();
    socket.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    socket.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 1450 });
    expect(detector.speeches()).toEqual([{ startMs: 0, endMs: 850 }]);
  });

  it("ends with nothing when the device ends it after only the chime", async () => {
    const { detector } = await setup();
    item("chime", "");
    expect(await detector.finish()).toBe("");
  });
});

describe("realtimeEndDetector with noise reduction", () => {
  let vad: FakeSocket;
  let stt: FakeSocket;

  // The samples of the audio sent to a session.
  const samples = (to: FakeSocket) =>
    to.sent.flatMap((event) => {
      if (event.type !== "input_audio_buffer.append") return [];
      const bytes = Uint8Array.from(atob((event as unknown as { audio: string }).audio), (c) => c.charCodeAt(0));
      return [...new Int16Array(bytes.buffer)];
    });
  const commits = () => stt.sent.filter((event) => event.type === "input_audio_buffer.commit").length;
  const transcribed = (id: string, transcript: string) => {
    stt.event({ type: "input_audio_buffer.committed", item_id: id });
    stt.event({ type: "conversation.item.input_audio_transcription.completed", item_id: id, transcript });
  };
  const speech = (startMs: number) => {
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: startMs });
    vad.event({ type: "input_audio_buffer.speech_stopped" });
    vad.event({ type: "input_audio_buffer.committed", item_id: "vad" });
  };
  // One second at 24kHz, where each sample is its position / 10.
  const second = (n: number) =>
    new Uint8Array(Int16Array.from({ length: 24000 }, (_, i) => Math.floor((n * 24000 + i) / 10)).buffer);

  async function setup() {
    const sockets = [new FakeSocket(), new FakeSocket()];
    let next = 0;
    connecting = () => sockets[next++];
    const onEnd = vi.fn(() => void detector.finish());
    const options = { ...VAD, noiseReduction: "near_field" } as const;
    const detector = realtimeEndDetector("key", options, { model: "gpt-transcribe" })(24000, onEnd);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const input = (s: FakeSocket) => (s.sent[0] as unknown as { session: { audio: { input: Record<string, unknown> } } }).session.audio.input;
    vad = sockets.find((s) => input(s).turn_detection) as FakeSocket;
    stt = sockets.find((s) => !input(s).turn_detection) as FakeSocket;
    return { detector, onEnd, input };
  }

  it("reduces the noise only for the VAD", async () => {
    const { input } = await setup();
    expect(input(vad).noise_reduction).toEqual({ type: "near_field" });
    expect(input(vad).transcription).toBeUndefined();
    expect(input(stt).noise_reduction).toBeNull();
    expect(input(stt).turn_detection).toBeNull();
    expect(input(stt).transcription).toEqual({ model: "gpt-transcribe", languages: ["ja"], keywords: ["ぬい"] });
  });

  it("transcribes the audio from where the VAD heard speech", async () => {
    const { detector, onEnd } = await setup();
    detector.append(second(0));
    expect(samples(stt)).toEqual([]);
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 500 });
    expect(samples(stt)[0]).toBe(1200);
    const before = samples(stt).length;
    detector.append(second(1));
    expect(samples(stt).length).toBe(before + 24000);
    vad.event({ type: "input_audio_buffer.speech_stopped" });
    expect(commits()).toBe(0);
    vad.event({ type: "input_audio_buffer.committed", item_id: "vad" });
    expect(commits()).toBe(1);
    expect(onEnd).not.toHaveBeenCalled();
    transcribed("a", "ペンライト");
    expect(onEnd).toHaveBeenCalledOnce();
    expect(await detector.finish()).toBe("ペンライト");
    expect(commits()).toBe(1);
  });

  it("sends no audio twice when the next speech starts inside the one before", async () => {
    const { detector, onEnd } = await setup();
    detector.append(second(0));
    speech(0);
    transcribed("chime", "");
    expect(onEnd).not.toHaveBeenCalled();
    const before = samples(stt).length;
    detector.append(second(1));
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 500 });
    expect(samples(stt).length).toBe(before + 24000);
  });

  it("waits for all the items, in the order they were said", async () => {
    const { detector, onEnd } = await setup();
    detector.append(second(0));
    speech(0);
    detector.append(second(1));
    speech(1000);
    transcribed("a", "あかく");
    expect(onEnd).not.toHaveBeenCalled();
    transcribed("b", "ひかって");
    expect(onEnd).toHaveBeenCalledOnce();
    expect(await detector.finish()).toBe("あかくひかって");
  });

  it("transcribes what was said when the device ends it", async () => {
    const { detector } = await setup();
    detector.append(second(0));
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    const transcript = detector.finish();
    expect(commits()).toBe(1);
    // The VAD hears the end too late to end it again.
    vad.event({ type: "input_audio_buffer.committed", item_id: "vad" });
    expect(commits()).toBe(1);
    transcribed("a", "ぱー");
    expect(await transcript).toBe("ぱー");
  });

  it("transcribes all of a voice too soft for the VAD when the device ends it", async () => {
    const { detector } = await setup();
    detector.append(second(0));
    const transcript = detector.finish();
    expect(samples(stt).length).toBeGreaterThan(23000);
    transcribed("a", "ぱー");
    expect(await transcript).toBe("ぱー");
  });

  // Audio at 24kHz of a level, as a square wave.
  const sound = (level: number, ms: number) =>
    new Uint8Array(Int16Array.from({ length: ms * 24 }, (_, i) => (i % 2 ? level : -level)).buffer);
  const cleared = () => stt.sent.filter((event) => event.type === "input_audio_buffer.clear").length;

  it("transcribes in a quiet room before the VAD hears the end", async () => {
    const { detector, onEnd } = await setup();
    detector.append(sound(50, 300));
    detector.append(sound(5000, 500));
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    detector.append(sound(5000, 100));
    for (let i = 0; i < 6; i++) detector.append(sound(50, 100));
    expect(commits()).toBe(0);
    detector.append(sound(50, 140));
    expect(commits()).toBe(1);
    // Only the VAD ends the speech.
    transcribed("a", "ペンライト");
    expect(onEnd).not.toHaveBeenCalled();
    detector.append(sound(50, 200));
    vad.event({ type: "input_audio_buffer.committed", item_id: "vad" });
    expect(commits()).toBe(1);
    expect(cleared()).toBe(1);
    expect(onEnd).toHaveBeenCalledOnce();
    expect(await detector.finish()).toBe("ペンライト");
  });

  it("transcribes what is said after the early end too", async () => {
    const { detector, onEnd } = await setup();
    detector.append(sound(50, 300));
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    detector.append(sound(5000, 500));
    detector.append(sound(50, 740));
    expect(commits()).toBe(1);
    transcribed("a", "あかく");
    detector.append(sound(5000, 500));
    detector.append(sound(50, 740));
    expect(commits()).toBe(2);
    transcribed("b", "ひかって");
    expect(onEnd).not.toHaveBeenCalled();
    vad.event({ type: "input_audio_buffer.committed", item_id: "vad" });
    expect(onEnd).toHaveBeenCalledOnce();
    expect(await detector.finish()).toBe("あかくひかって");
  });

  it("keeps what is said after the early end when the chunk ends quiet", async () => {
    const { detector } = await setup();
    detector.append(sound(50, 300));
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    detector.append(sound(5000, 500));
    detector.append(sound(50, 740));
    transcribed("a", "あかく");
    const chunk = new Uint8Array(300 * 48);
    chunk.set(sound(5000, 200));
    chunk.set(sound(50, 100), 200 * 48);
    detector.append(chunk);
    const transcript = detector.finish();
    expect(cleared()).toBe(0);
    expect(commits()).toBe(2);
    transcribed("b", "ひかって");
    expect(await transcript).toBe("あかくひかって");
  });

  it("does not take a voice for quiet when no quiet came before it", async () => {
    const { detector } = await setup();
    detector.append(sound(3000, 200));
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    for (let i = 0; i < 9; i++) detector.append(sound(3000 + i * 500, 100));
    expect(commits()).toBe(0);
    // Once it is quiet, the quiet counts from there.
    detector.append(sound(50, 600));
    expect(commits()).toBe(0);
    detector.append(sound(50, 140));
    expect(commits()).toBe(1);
  });

  it("tells the speeches of a burst apart by the times from the VAD", async () => {
    const { detector, onEnd } = await setup();
    for (let i = 0; i < 4; i++) detector.append(second(i));
    const at = (index: number) => samples(stt)[index] / 2400;
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    vad.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 1000 });
    let before = samples(stt).length;
    vad.event({ type: "input_audio_buffer.committed", item_id: "vad" });
    // The audio after the end was taken back.
    expect(cleared()).toBe(1);
    expect(samples(stt).length - before).toBe(24000);
    expect(at(before)).toBe(0);
    before = samples(stt).length;
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 1500 });
    expect(at(before)).toBe(1.5);
    vad.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 3500 });
    before = samples(stt).length;
    vad.event({ type: "input_audio_buffer.committed", item_id: "vad" });
    expect(samples(stt).length - before).toBe(0);
    expect(commits()).toBe(2);
    transcribed("a", "あかく");
    expect(onEnd).not.toHaveBeenCalled();
    transcribed("b", "ひかって");
    expect(await detector.finish()).toBe("あかくひかって");
  });

  it("does not transcribe two speeches of a burst as one", async () => {
    const { detector } = await setup();
    detector.append(sound(50, 300));
    detector.append(sound(5000, 500));
    detector.append(sound(50, 1000));
    detector.append(sound(5000, 500));
    detector.append(sound(50, 900));
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    detector.append(sound(50, 100));
    expect(commits()).toBe(0);
  });

  it("leaves the end to the VAD with voices around", async () => {
    const { detector } = await setup();
    detector.append(sound(50, 300));
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    detector.append(sound(5000, 500));
    for (let i = 0; i < 5; i++) {
      detector.append(sound(50, 400));
      detector.append(sound(500, 100));
    }
    expect(commits()).toBe(0);
    vad.event({ type: "input_audio_buffer.committed", item_id: "vad" });
    expect(commits()).toBe(1);
  });

  it("sends the hint only to the session that transcribes", async () => {
    const { detector } = await setup();
    detector.hint(["ぐー"]);
    expect(vad.sent).toHaveLength(1);
    expect(stt.sent).toHaveLength(2);
    // A rejected hint does not end the session.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stt.event({ type: "error", error: { event_id: "hint", message: "bad" } });
    detector.append(second(0));
    speech(0);
    transcribed("a", "ぐー");
    expect(await detector.finish()).toBe("ぐー");
    warn.mockRestore();
  });

  it("leaves the recording to be transcribed elsewhere when the transcription fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { detector, onEnd } = await setup();
    detector.append(second(0));
    speech(0);
    stt.event({ type: "input_audio_buffer.committed", item_id: "a" });
    stt.event({ type: "conversation.item.input_audio_transcription.failed", item_id: "a", error: { message: "bad" } });
    expect(onEnd).toHaveBeenCalledOnce();
    expect(await detector.finish()).toBeNull();
    warn.mockRestore();
  });

  it("waits for the end of a speech when the transcription session is lost in it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { detector, onEnd } = await setup();
    detector.append(second(0));
    speech(0);
    vad.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 900 });
    stt.event({ type: "error", error: { message: "bad" } });
    expect(onEnd).not.toHaveBeenCalled();
    vad.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 2000 });
    expect(onEnd).toHaveBeenCalled();
    expect(await detector.finish()).toBeNull();
    warn.mockRestore();
  });

  it("still hears the end after the transcription session was lost", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { detector, onEnd } = await setup();
    stt.event({ type: "error", error: { message: "bad" } });
    expect(onEnd).not.toHaveBeenCalled();
    detector.append(second(0));
    speech(0);
    expect(onEnd).toHaveBeenCalled();
    expect(await detector.finish()).toBeNull();
    warn.mockRestore();
  });
});

describe("QuietMeter", () => {
  const tone = (level: number, ms: number) => new Int16Array(ms * 24).fill(level);

  it("measures the quiet since the last sound, in any noise", () => {
    for (const noise of [0, 20, 400]) {
      const meter = new QuietMeter(24000, 700);
      meter.push(tone(noise, 200));
      meter.push(tone(5000, 300));
      expect(meter.quietMs).toBe(0);
      meter.push(tone(noise, 250));
      meter.push(tone(noise, 250));
      expect(meter.quietMs).toBe(500);
      expect(meter.soundAfterPause).toBe(0);
      meter.push(tone(noise, 200));
      meter.push(tone(5000, 300));
      expect(meter.soundAfterPause / 24).toBe(1220);
    }
  });
});

describe("vadOptionsFrom", () => {
  beforeEach(() => {
    socket = new FakeSocket();
    connecting = () => socket;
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
