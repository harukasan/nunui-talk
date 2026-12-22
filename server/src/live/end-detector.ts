import { base64, connect, type LiveDelay, REALTIME_RATE } from "../stt/realtime";
import { PcmResampler } from "../stt/resample";
import { KEYWORDS, keywordsWith } from "../stt/transcriber";

// Tells when the speaker has stopped, from the PCM as it arrives.
export interface EndDetector {
  append(pcm: Uint8Array): void;
  // Ends the speech, also when the device ends it before the silence. Resolves
  // to the transcript if the detector transcribes, or null to transcribe the
  // recording some other way.
  finish(): Promise<string | null>;
  // Words the speaker is likely to say, such as the choices of listen, for
  // the detector that transcribes.
  hint(words: string[]): void;
  close(): void;
}

export type EndDetectorFactory = (rate: number, onEnd: () => void) => EndDetector;

export interface LiveTranscription {
  model: string;
  // Only for gpt-live-transcribe.
  delay?: LiveDelay;
}

// How the Realtime API's VAD hears the end of the speech.
export interface VadOptions {
  // The silence after which the speech has ended.
  silenceMs: number;
  // 0 to 1, or null for the API's default (0.5). Higher needs louder speech, so
  // that the voices of a noisy room do not keep the speech going.
  threshold: number | null;
  // How much of the audio before the VAD heard speech goes into the item, or
  // null for the API's default (300ms). A soft first sound, such as the と of
  // トナカイ, can come before the VAD hears it and be lost from the transcript.
  prefixMs: number | null;
  // Noise reduction before the VAD and the transcription, or null for none.
  // near_field is for a microphone close to the mouth, as in the nui.
  noiseReduction: (typeof NOISE_REDUCTIONS)[number] | null;
}

const NOISE_REDUCTIONS = ["near_field", "far_field"] as const;

// Reads the VAD options from the environment. Empty means the API's default
// threshold or no noise reduction. A bad value would make the API reject the
// session.update, and then only the tap or the recording limit would end the
// speech, so it is warned about and left to the API's default instead. The
// values are unknown, as Wrangler vars may also be JSON numbers or objects.
export function vadOptionsFrom(env: {
  LIVE_SILENCE_MS: unknown;
  LIVE_VAD_THRESHOLD?: unknown;
  LIVE_NOISE_REDUCTION?: unknown;
  LIVE_VAD_PREFIX_MS?: unknown;
}): VadOptions {
  const silenceMs = Number(env.LIVE_SILENCE_MS);
  const threshold = readNumber(
    env.LIVE_VAD_THRESHOLD,
    (value) => Number.isFinite(value) && value >= 0 && value <= 1,
    "LIVE_VAD_THRESHOLD must be 0 to 1",
  );
  // A prefix as long as the silence could reach back into the item before,
  // and the joined transcript could say its end twice.
  const maxPrefixMs = Math.min(MAX_PREFIX_MS, silenceMs - 1);
  const prefixMs = readNumber(
    env.LIVE_VAD_PREFIX_MS,
    (value) => Number.isInteger(value) && value >= 0 && value <= maxPrefixMs,
    `LIVE_VAD_PREFIX_MS must be an integer from 0 to ${maxPrefixMs} (shorter than LIVE_SILENCE_MS)`,
  );
  const noise = typeof env.LIVE_NOISE_REDUCTION === "string" ? env.LIVE_NOISE_REDUCTION.trim() : env.LIVE_NOISE_REDUCTION;
  const known = NOISE_REDUCTIONS.find((type) => type === noise) ?? null;
  if (noise !== undefined && noise !== null && noise !== "" && !known) {
    console.warn({ vad: "LIVE_NOISE_REDUCTION must be near_field or far_field, so none is used", value: noise });
  }
  return { silenceMs, threshold, prefixMs, noiseReduction: known };
}

// The longest prefix taken, as more only adds noise before the speech.
const MAX_PREFIX_MS = 2000;

// Reads a number given as a string or a JSON number. Empty is null, for the
// API's default, and so is a value that is not `valid`, with a warning.
function readNumber(raw: unknown, valid: (value: number) => boolean, rule: string): number | null {
  const text = typeof raw === "string" ? raw.trim() : raw;
  if (text === undefined || text === null || text === "") return null;
  const value = typeof text === "number" ? text : typeof text === "string" ? Number(text) : Number.NaN;
  if (valid(value)) return value;
  console.warn({ vad: `${rule}, so the API's default is used`, value: raw });
  return null;
}

// The event_id of the session.update that hint sends.
const HINT_EVENT = "hint";

// How long to wait for the transcript after the device ends the speech.
const TRANSCRIPT_TIMEOUT_MS = 10_000;

// Uses the voice activity detection of the Realtime API. With `transcription`,
// the same session also transcribes the speech, and the turn ends when the
// transcript is complete. Without it, the recording is transcribed elsewhere
// (gpt-transcribe hears short numbers better). If the Realtime API is not
// reachable, only the device's tap ends the speech.
export function realtimeEndDetector(
  apiKey: string,
  vad: VadOptions,
  transcription: LiveTranscription | null,
  fetcher: typeof fetch = fetch,
): EndDetectorFactory {
  return (rate, onEnd) => {
    const resampler = new PcmResampler(rate, REALTIME_RATE);
    // PCM that arrives while connecting.
    const queued: Uint8Array[] = [];
    let ws: WebSocket | null = null;
    let closed = false;
    let spoke = false;
    let committed = false;
    // Between speech_started and the commit of that speech.
    let speaking = false;
    // finish() committed the speech, and the item has not come yet.
    let committing = false;
    // The items of the speech in order, and their transcripts once complete.
    // The VAD cuts the speech at each pause, and the start chime may be an
    // item of its own, so the transcript is all of them.
    const items: string[] = [];
    const texts = new Map<string, string>();
    // Set when the device has ended the speech and waits for the transcript.
    let finishing = false;
    let keywords = KEYWORDS;
    let settle: (transcript: string | null) => void = () => {};
    const transcript = new Promise<string | null>((resolve) => {
      settle = resolve;
    });

    const transcriptionConfig = () =>
      transcription && { transcription: { ...transcription, languages: ["ja"], keywords } };

    const update = (socket: WebSocket) =>
      socket.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "transcription",
            audio: {
              input: {
                format: { type: "audio/pcm", rate: REALTIME_RATE },
                ...transcriptionConfig(),
                noise_reduction: vad.noiseReduction && { type: vad.noiseReduction },
                turn_detection: {
                  type: "server_vad",
                  silence_duration_ms: vad.silenceMs,
                  ...(vad.threshold !== null && { threshold: vad.threshold }),
                  ...(vad.prefixMs !== null && { prefix_padding_ms: vad.prefixMs }),
                },
              },
            },
          },
        }),
      );

    const send = (socket: WebSocket, pcm: Uint8Array) => {
      const out = resampler.push(pcm);
      const audio = base64(new Uint8Array(out.buffer, out.byteOffset, out.byteLength));
      socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
    };

    // Ends the speech once nobody speaks and every item is transcribed. Only
    // noise such as the start chime is not the end, until the device ends it.
    // Once finish() has been called, the turn is already ending, and onEnd
    // would call finish() again.
    const settleItems = () => {
      if (speaking || committing || items.some((id) => !texts.has(id))) return;
      const text = items.map((id) => texts.get(id)).join("").trim();
      if (!finishing && !text) return;
      settle(text);
      if (!finishing) onEnd();
    };

    connect(apiKey, fetcher)
      .then((socket) => {
        if (closed) {
          socket.close();
          return;
        }
        socket.addEventListener("message", (event) => {
          const message = JSON.parse(String(event.data));
          switch (message.type) {
            case "input_audio_buffer.speech_started":
              spoke = true;
              speaking = true;
              // A new item, which finish() has to commit if the VAD does not.
              committed = false;
              break;
            case "input_audio_buffer.speech_stopped":
              // Silence before any speech is not the end. With transcription,
              // the end waits for the transcript.
              if (spoke && !transcription) onEnd();
              break;
            case "input_audio_buffer.committed":
              committed = true;
              speaking = false;
              committing = false;
              items.push(message.item_id);
              break;
            case "conversation.item.input_audio_transcription.completed":
              texts.set(message.item_id, String(message.transcript ?? ""));
              settleItems();
              break;
            case "conversation.item.input_audio_transcription.failed":
              console.warn({ vad: "transcription failed", error: message.error });
              settle(null);
              onEnd();
              break;
            case "error":
              console.warn({ vad: message.error?.message ?? message });
              // The keywords of a hint are only help, so the session goes on.
              if (message.error?.event_id !== HINT_EVENT) settle(null);
              break;
          }
        });
        socket.addEventListener("close", () => settle(null));
        update(socket);
        for (const pcm of queued) send(socket, pcm);
        queued.length = 0;
        ws = socket;
      })
      .catch((e) => {
        console.warn({ vad: e instanceof Error ? e.message : String(e) });
        settle(null);
      });

    return {
      append(pcm) {
        if (closed) return;
        if (ws) send(ws, pcm);
        else queued.push(pcm);
      },
      finish() {
        if (!transcription || !ws) return Promise.resolve(null);
        finishing = true;
        // The VAD commits by itself when it hears the end.
        if (!committed) {
          committing = true;
          ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
        }
        settleItems();
        let timer: ReturnType<typeof setTimeout> | null = null;
        const timeout = new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), TRANSCRIPT_TIMEOUT_MS);
        });
        return Promise.race([transcript, timeout]).finally(() => clearTimeout(timer));
      },
      hint(words) {
        if (closed) return;
        keywords = keywordsWith(words);
        // Before the connection, the first update takes them. After it, only
        // the transcription changes, as the audio may have started.
        if (!ws || !transcription) return;
        ws.send(
          JSON.stringify({
            type: "session.update",
            event_id: HINT_EVENT,
            session: { type: "transcription", audio: { input: transcriptionConfig() } },
          }),
        );
      },
      close() {
        closed = true;
        ws?.close();
      },
    };
  };
}
