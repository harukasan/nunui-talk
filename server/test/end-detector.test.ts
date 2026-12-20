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
vi.mock("../src/stt/realtime", async (original) => ({
  ...(await original<typeof import("../src/stt/realtime")>()),
  connect: vi.fn(async () => socket),
}));

const { realtimeEndDetector } = await import("../src/live/end-detector");

const VAD = { silenceMs: 800, threshold: 0.6, noiseReduction: "near_field" } as const;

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
