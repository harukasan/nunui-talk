import { base64, connect, REALTIME_RATE } from "../clients/stt/realtime";
import { PcmResampler } from "../clients/stt/resample";
import { KEYWORDS, keywordsWith } from "../clients/stt/transcriber";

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
  // Whether words were heard so far: "some" also while somebody speaks or the
  // transcript is still to come. "unknown" when the detector is not connected or
  // has failed, so that it could not have heard them.
  words(): "some" | "none" | "unknown";
  // Where somebody spoke, in order. Empty when the detector heard nobody, or
  // cannot tell.
  speeches(): Speech[];
  close(): void;
}

// A part of the audio of the turn, in ms from its start. Without endMs, the
// speech goes on.
export interface Speech {
  startMs: number;
  endMs?: number;
}

// How much of the sound around a speech goes with it, as the VAD hears it a
// little late.
const BEFORE_SPEECH_MS = 300;
const AFTER_SPEECH_MS = 200;
// prefix_padding_ms of the API when it is not set.
const DEFAULT_PREFIX_MS = 300;

export type EndDetectorFactory = (rate: number, onEnd: () => void) => EndDetector;

export interface LiveTranscription {
  model: string;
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
  // Noise reduction before the VAD, or null for none: near_field is for a
  // microphone close to the mouth, far_field for one across the room. It keeps
  // the voices around from being heard as the speaker's, but also takes away
  // soft first consonants, so the transcription gets the audio without it.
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
// the speech is also transcribed as it ends, and the turn ends when the
// transcript is complete. Without it, the recording is transcribed elsewhere.
// If the Realtime API is not reachable, only the device's tap ends the speech.
//
// A session has one noise reduction for both the VAD and the transcription. So
// with noise reduction, a second session without it transcribes: it gets the
// audio of each speech that the VAD hears, and is told where the speech ends.
// Telling it takes a round trip, so in a quiet room it is told a little before
// the VAD hears the end.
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
    // Where the last speech ended, in ms of the audio sent.
    let endMs: number | undefined;
    const speeches: Speech[] = [];
    // How many commits were sent whose item has not come yet.
    let committing = 0;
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
    // Set when no more will be heard from the session.
    let failed = false;
    const fail = () => {
      failed = true;
      settle(null);
    };

    const transcriptionConfig = () =>
      transcription && { transcription: { ...transcription, languages: ["ja"], keywords } };

    // Ends the speech once nobody speaks and every item is transcribed. Only
    // noise such as the start chime is not the end, until the device ends it.
    // Once finish() has been called, the turn is already ending, and onEnd
    // would call finish() again.
    const settleItems = () => {
      if (speaking || committing > 0 || items.some((id) => !texts.has(id))) return;
      const text = items.map((id) => texts.get(id)).join("").trim();
      if (!finishing && !text) return;
      settle(text);
      if (!finishing) onEnd();
    };

    // The events of the session that transcribes.
    const onTranscription = (message: { type: string; item_id: string; transcript?: string }) => {
      switch (message.type) {
        case "input_audio_buffer.committed":
          committing = Math.max(0, committing - 1);
          items.push(message.item_id);
          break;
        case "conversation.item.input_audio_transcription.completed":
          texts.set(message.item_id, String(message.transcript ?? ""));
          settleItems();
          break;
      }
    };

    const second =
      transcription && vad.noiseReduction
        ? secondSession(apiKey, fetcher, Math.max(vad.silenceMs / 2, vad.silenceMs - EARLY_MS), {
            config: () => transcriptionConfig() ?? {},
            onCommit: () => committing++,
            onEvent: onTranscription,
            onLost: () => {
              fail();
              // The speech has ended already, so nothing else would say so.
              if (!finishing && !speaking && (committing > 0 || items.some((id) => !texts.has(id)))) onEnd();
            },
          })
        : null;

    const update = (socket: WebSocket) =>
      socket.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "transcription",
            audio: {
              input: {
                format: { type: "audio/pcm", rate: REALTIME_RATE },
                ...(!second && transcriptionConfig()),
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
      socket.send(appendEvent(out));
      second?.append(out);
    };

    connect(apiKey, fetcher)
      .then((socket) => {
        if (closed) {
          socket.close();
          return;
        }
        socket.addEventListener("message", (event) => {
          const message = JSON.parse(String(event.data));
          // finish() has ended the speech in the second session by itself.
          if (second && finishing) return;
          switch (message.type) {
            case "input_audio_buffer.speech_started": {
              spoke = true;
              speaking = true;
              // A new item, which finish() has to commit if the VAD does not.
              committed = false;
              // The API counts the prefix in the start, and the silence in the end.
              // At the beginning of the sound the prefix is cut short, nobody
              // knows by how much: nothing is taken off.
              const startMs = Number(message.audio_start_ms ?? 0);
              speeches.push({
                startMs: startMs > 0 ? Math.max(0, startMs + (vad.prefixMs ?? DEFAULT_PREFIX_MS) - BEFORE_SPEECH_MS) : 0,
              });
              second?.start(startMs);
              break;
            }
            case "input_audio_buffer.speech_stopped":
              endMs = message.audio_end_ms;
              if (endMs !== undefined && speeches.length > 0) {
                const last = speeches[speeches.length - 1];
                last.endMs = Math.max(last.startMs, endMs - vad.silenceMs + AFTER_SPEECH_MS);
              }
              // Silence before any speech is not the end. With transcription,
              // the end waits for the transcript.
              if (spoke && (!transcription || second?.lost)) onEnd();
              break;
            case "input_audio_buffer.committed":
              committed = true;
              speaking = false;
              if (second) {
                second.end(endMs);
                // Its transcript may be there already.
                settleItems();
              } else {
                onTranscription(message);
              }
              break;
            case "conversation.item.input_audio_transcription.completed":
              onTranscription(message);
              break;
            case "conversation.item.input_audio_transcription.failed":
              console.warn({ vad: "transcription failed", error: message.error });
              fail();
              onEnd();
              break;
            case "error":
              console.warn({ vad: message.error?.message ?? message });
              // The keywords of a hint are only help, so the session goes on.
              if (message.error?.event_id !== HINT_EVENT) fail();
              break;
          }
        });
        socket.addEventListener("close", fail);
        update(socket);
        for (const pcm of queued) send(socket, pcm);
        queued.length = 0;
        ws = socket;
      })
      .catch((e) => {
        console.warn({ vad: e instanceof Error ? e.message : String(e) });
        fail();
      });

    return {
      append(pcm) {
        if (closed) return;
        if (ws) send(ws, pcm);
        else queued.push(pcm);
      },
      finish() {
        if (!transcription || !ws || second?.lost) return Promise.resolve(null);
        finishing = true;
        // The VAD commits by itself when it hears the end.
        if (!committed) {
          committed = true;
          if (second) {
            // Speech that the VAD has not heard is in none of the items yet.
            if (!speaking) second.start(0);
            speaking = false;
            second.end();
          } else {
            committing++;
            ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
          }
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
        if (!transcription) return;
        // Before the connection, the first update takes them. After it, only
        // the transcription changes, as the audio may have started.
        const event = JSON.stringify({
          type: "session.update",
          event_id: HINT_EVENT,
          session: { type: "transcription", audio: { input: transcriptionConfig() } },
        });
        if (second) second.hint(event);
        else ws?.send(event);
      },
      words() {
        if (!ws || failed) return "unknown";
        if (!transcription) return spoke ? "some" : "none";
        const quiet = !speaking && committing === 0 && items.every((id) => texts.get(id)?.trim() === "");
        return quiet ? "none" : "some";
      },
      // Once it has failed, more may have been said than it heard.
      speeches: () => (failed ? [] : speeches),
      close() {
        closed = true;
        ws?.close();
        second?.close();
      },
    };
  };
}

function appendEvent(samples: Int16Array): string {
  const audio = base64(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
  return JSON.stringify({ type: "input_audio_buffer.append", audio });
}

// How long before the VAD hears the end the second session is told to
// transcribe: about a round trip to the API.
const EARLY_MS = 100;

// The VAD hears the end within this time after the second session was told
// early. Later, more may have been said, which is transcribed too.
const EARLY_END_MS = 700;

// The VAD tells of the end within this time. Later, the audio came in a burst,
// as while connecting, and may have the next speech in it.
const LATE_END_MS = 500;

// The API rejects a commit of less audio.
const MIN_COMMIT_MS = 100;

// Tells how long it has been quiet, from the loudness against the quietest
// moment so far. With voices around it never gets quiet, and the VAD decides.
export class QuietMeter {
  private floor = Number.POSITIVE_INFINITY;
  private sum = 0;
  private count = 0;
  private quiet = 0;
  private samples = 0;
  // The level of each frame of 20ms.
  private readonly levels: number[] = [];
  // Where a sound last came after a pause of `pauseMs`, in samples.
  soundAfterPause = 0;

  constructor(
    private readonly rate: number,
    private readonly pauseMs: number,
  ) {}

  push(samples: Int16Array) {
    const frame = this.rate / 50;
    for (let i = 0; i < samples.length; i++) {
      this.sum += samples[i] * samples[i];
      this.samples++;
      if (++this.count < frame) continue;
      const level = Math.sqrt(this.sum / frame);
      this.sum = 0;
      this.count = 0;
      this.levels.push(level);
      // Much quieter than ever: what was taken for quiet was a sound.
      if (level * 3 + 10 < this.floor) this.quiet = 0;
      this.floor = Math.min(this.floor, level);
      if (level <= this.floor * 3 + 10) {
        this.quiet += frame;
      } else {
        if (this.quietMs >= this.pauseMs) this.soundAfterPause = this.samples;
        this.quiet = 0;
      }
    }
  }

  // Whether a sound much louder than the quiet came at or after `from`, in
  // samples. Without one, as when the audio starts within a word, it is not
  // known yet how loud the quiet is.
  heardSince(from: number): boolean {
    const loudest = this.levels.slice(Math.floor(from / (this.rate / 50))).reduce((a, b) => Math.max(a, b), 0);
    return loudest > this.floor * 10 + 10;
  }

  get quietMs(): number {
    return (this.quiet * 1000) / this.rate;
  }
}

// The session that transcribes what the VAD of the other session hears. It has
// no VAD and no noise reduction. After `earlyMs` of quiet it transcribes
// without waiting for the VAD.
function secondSession(
  apiKey: string,
  fetcher: typeof fetch,
  earlyMs: number,
  on: {
    config: () => object;
    // An item will come.
    onCommit: () => void;
    onEvent: (message: { type: string; item_id: string; transcript?: string }) => void;
    onLost: () => void;
  },
) {
  let ws: WebSocket | null = null;
  let closed = false;
  let lost = false;
  // Events to send once connected.
  const queued: string[] = [];
  // The audio of the turn, with where each part starts. Positions are in
  // samples from the start of the turn.
  const history: { at: number; samples: Int16Array }[] = [];
  let written = 0;
  // Between speeches, the audio waits for the VAD to hear one.
  let streaming = false;
  // Where the audio of the next item starts, and how far it was sent.
  let itemStart = 0;
  let sentTo = 0;
  const meter = new QuietMeter(REALTIME_RATE, earlyMs);
  // Where the early commit of this speech was.
  let early: number | null = null;

  const position = (ms: number) => Math.floor((ms * REALTIME_RATE) / 1000);
  const commit = () => {
    on.onCommit();
    send(JSON.stringify({ type: "input_audio_buffer.commit" }));
    itemStart = sentTo;
  };
  const clear = () => send(JSON.stringify({ type: "input_audio_buffer.clear" }));
  const sendAudio = (from: number, to: number) => {
    for (const { at, samples } of history) {
      const part = samples.subarray(Math.max(0, from - at), Math.max(0, to - at));
      if (part.length > 0) send(appendEvent(part));
    }
    sentTo = to;
  };
  const send = (event: string) => {
    if (closed || lost) return;
    if (ws) ws.send(event);
    else queued.push(event);
  };
  const lose = (error: unknown) => {
    if (closed || lost) return;
    lost = true;
    console.warn({ vad: "the transcription session was lost", error });
    on.onLost();
  };

  connect(apiKey, fetcher)
    .then((socket) => {
      if (closed) {
        socket.close();
        return;
      }
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data));
        if (message.type === "error" && message.error?.event_id === HINT_EVENT) {
          // The keywords of a hint are only help, so the session goes on.
          console.warn({ vad: message.error?.message ?? message });
        } else if (message.type === "error" || message.type === "conversation.item.input_audio_transcription.failed") {
          lose(message.error);
        } else {
          on.onEvent(message);
        }
      });
      socket.addEventListener("close", () => lose("closed"));
      const input = {
        format: { type: "audio/pcm", rate: REALTIME_RATE },
        ...on.config(),
        noise_reduction: null,
        turn_detection: null,
      };
      socket.send(JSON.stringify({ type: "session.update", session: { type: "transcription", audio: { input } } }));
      for (const event of queued) socket.send(event);
      queued.length = 0;
      ws = socket;
    })
    .catch((e) => lose(e instanceof Error ? e.message : String(e)));

  return {
    get lost() {
      return lost;
    },
    append(samples: Int16Array) {
      if (lost) return;
      history.push({ at: written, samples });
      written += samples.length;
      meter.push(samples);
      // Said after a pause, so the end is still to come.
      if (early !== null && meter.soundAfterPause > early) early = null;
      if (!streaming) return;
      send(appendEvent(samples));
      sentTo = written;
      // Audio that came in a burst may have two speeches, which only the VAD
      // tells apart. One starts within a second, after the prefix.
      const single = meter.soundAfterPause <= itemStart + REALTIME_RATE;
      if (early === null && single && meter.quietMs >= earlyMs && meter.heardSince(itemStart)) {
        early = written;
        commit();
      }
    },
    // Sends the audio from `startMs` of the turn on. What an earlier speech
    // has sent is not sent again.
    start(startMs: number) {
      if (streaming) return;
      streaming = true;
      early = null;
      itemStart = Math.min(written, Math.max(sentTo, position(startMs)));
      sendAudio(itemStart, written);
    },
    // Ends the speech at `endMs` of the turn, or now, and transcribes what has
    // not been yet.
    end(endMs?: number) {
      if (!streaming) return;
      streaming = false;
      if (early !== null && written - early <= position(EARLY_END_MS)) {
        // Only quiet came since then. The next speech may start in it.
        clear();
        sentTo = early;
        return;
      }
      const end = endMs === undefined ? written : Math.min(written, Math.max(itemStart, position(endMs)));
      if (written - end > position(LATE_END_MS)) {
        clear();
        sendAudio(itemStart, end);
      }
      if (sentTo - itemStart >= position(MIN_COMMIT_MS)) commit();
      else clear();
    },
    hint(event: string) {
      // Before the connection, the first update takes the words.
      if (ws) send(event);
    },
    close() {
      closed = true;
      ws?.close();
    },
  };
}
