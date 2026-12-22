import { base64, connect, type LiveDelay, REALTIME_RATE } from "./realtime";
import { PcmResampler } from "./resample";
import { AudioTooLarge, KEYWORDS, type StreamTranscriber } from "./transcriber";

const APPEND_SAMPLES = REALTIME_RATE / 10; // send 100ms at a time
// Counted from the commit, since the upload itself can take up to the device's 30s limit.
const FINAL_TIMEOUT_MS = 15_000;

// Transcribes PCM while it is still arriving, so that the transcript is
// almost ready when the device stops sending.
export function liveTranscriber(
  apiKey: string,
  model: string,
  delay: LiveDelay,
  fetcher: typeof fetch = fetch,
): StreamTranscriber {
  return async (body, rate, maxBytes, timings) => {
    const started = Date.now();
    const ws = await connect(apiKey, fetcher);
    try {
      const final = waitForTranscript(ws, started);
      // Keep a close before the commit from becoming an unhandled rejection.
      final.transcript.catch(() => {});
      ws.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "transcription",
            audio: {
              input: {
                format: { type: "audio/pcm", rate: REALTIME_RATE },
                transcription: { model, languages: ["ja"], keywords: KEYWORDS, delay },
                turn_detection: null,
              },
            },
          },
        }),
      );

      const resampler = new PcmResampler(rate, REALTIME_RATE);
      let pending: Int16Array[] = [];
      let pendingSamples = 0;
      let totalSamples = 0;
      let size = 0;
      const flush = () => {
        if (pendingSamples === 0) return;
        const samples = new Int16Array(pendingSamples);
        let offset = 0;
        for (const part of pending) {
          samples.set(part, offset);
          offset += part.length;
        }
        ws.send(
          JSON.stringify({
            type: "input_audio_buffer.append",
            audio: base64(new Uint8Array(samples.buffer)),
          }),
        );
        pending = [];
        pendingSamples = 0;
      };

      for await (const chunk of body) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new AudioTooLarge(`audio must be at most ${maxBytes} bytes`);
        const out = resampler.push(chunk);
        pending.push(out);
        pendingSamples += out.length;
        totalSamples += out.length;
        if (pendingSamples >= APPEND_SAMPLES) flush();
      }
      flush();
      const uploaded = Date.now();
      timings.record("upload", uploaded - started);

      // The API rejects a commit with less than 100ms of audio.
      if (totalSamples < APPEND_SAMPLES) return "";
      ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      final.startTimeout();
      const transcript = await final.transcript;
      timings.record("stt", Date.now() - uploaded);
      return transcript;
    } finally {
      ws.close();
    }
  };
}

// Listens from the start, so that no event is missed, but the timeout starts
// only when startTimeout is called.
function waitForTranscript(
  ws: WebSocket,
  started: number,
): { transcript: Promise<string>; startTimeout: () => void } {
  let deltas = 0;
  let firstDelta = 0;
  let lastDelta = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startTimeout = () => {};
  const transcript = new Promise<string>((resolve, reject) => {
    startTimeout = () => {
      timer = setTimeout(() => reject(new Error("Realtime transcription timed out")), FINAL_TIMEOUT_MS);
    };
    const done = (fn: () => void) => {
      clearTimeout(timer);
      fn();
    };
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      switch (message.type) {
        case "conversation.item.input_audio_transcription.delta":
          deltas += 1;
          lastDelta = Date.now() - started;
          firstDelta ||= lastDelta;
          break;
        case "conversation.item.input_audio_transcription.completed":
          console.log({ live: "completed", deltas, firstDeltaMs: firstDelta, lastDeltaMs: lastDelta, completedMs: Date.now() - started });
          done(() => resolve(message.transcript ?? ""));
          break;
        case "conversation.item.input_audio_transcription.failed":
          done(() => reject(new Error(`Realtime transcription failed: ${JSON.stringify(message.error)}`)));
          break;
        case "error":
          done(() => reject(new Error(`Realtime API error: ${message.error?.message ?? JSON.stringify(message)}`)));
          break;
      }
    });
    ws.addEventListener("close", (event) =>
      done(() => reject(new Error(`Realtime WebSocket closed: ${event.code} ${event.reason}`))),
    );
  });
  return { transcript, startTimeout };
}
