import { pcmToWav } from "../clients/stt/audio";
import type { Transcriber } from "../clients/stt/transcriber";
import type { EndDetector, EndDetectorFactory } from "./end-detector";

// How long the detector must go on hearing no words after noWordsBytes, before
// the turn ends. What it hears comes a little after the audio, and later when
// the audio came in a burst, as when connecting took long.
export const NO_WORDS_WAIT_MS = 1500;

export interface LiveTurnOptions {
  rate: number;
  maxBytes: number;
  transcribe: Transcriber;
  // Makes the reply from the transcript, which is "" when nothing was heard.
  // `pcm` gives the speech.
  reply: (transcript: string, pcm: () => Uint8Array) => Promise<object>;
  // Gets the reply, after which the turn is over.
  replied: (reply: object) => void;
  // Gets why the reply failed, in place of it.
  failed: (message: string) => void;
  // Called once as soon as the turn ends, with why, before the transcription.
  // `speech` gives the parts where the detector heard somebody speak, joined, or
  // the whole recording when it cannot tell.
  ended?: (reason: string, speech: () => Uint8Array) => void;
  // Ends the turn as "no_words" when no words were heard in this much audio.
  noWordsBytes?: number;
  // Gives the reply to a turn that is over without its speech being transcribed
  // or replied to, or null to reply to it. Not asked when the detector could
  // not hear whether anybody spoke.
  ignore?: (reason: string) => Promise<object | null>;
  // Gets how many seconds of audio the turn had, before the reply, for the costs.
  heard?: (seconds: number) => void;
}

// One turn of streamed speech: the PCM comes in chunks, and the turn ends when
// the speaker stops, when the device ends it (the second tap), or at maxBytes.
// Then the speech is transcribed, and `reply` makes the reply to it.
export class LiveTurn {
  private chunks: Uint8Array[] = [];
  private size = 0;
  // Made with the first audio, so that a text turn opens no transcription.
  private detector: EndDetector | null = null;
  private words: string[] = [];
  private finished: Promise<string> | null = null;
  private text: string | null = null;
  // Since when there have been no words after noWordsBytes.
  private quietSince: number | null = null;
  private settle: (reason: string) => void = () => {};
  // Resolves to why the turn ended, once it has replied or been aborted.
  readonly done = new Promise<string>((resolve) => {
    this.settle = resolve;
  });

  constructor(
    private readonly options: LiveTurnOptions,
    private readonly detectEnd: EndDetectorFactory,
  ) {}

  audio(chunk: Uint8Array) {
    if (this.finished) return;
    this.chunks.push(chunk);
    this.size += chunk.byteLength;
    if (!this.detector) {
      this.detector = this.detectEnd(this.options.rate, () => void this.end("silence"));
      if (this.words.length > 0) this.detector.hint(this.words);
    }
    this.detector.append(chunk);
    if (this.size >= this.options.maxBytes) {
      void this.end("max");
    } else if (this.options.noWordsBytes && this.size >= this.options.noWordsBytes) {
      if (this.detector.words() !== "none") this.quietSince = null;
      else if (Date.now() - (this.quietSince ??= Date.now()) >= NO_WORDS_WAIT_MS) void this.end("no_words");
    }
  }

  // Replies once, however many times the turn ends. Resolves to the reason.
  end(reason: string): Promise<string> {
    if (!this.finished) this.options.ended?.(reason, () => this.speech());
    this.finished ??= this.reply(reason).then((r) => {
      this.settle(r);
      return r;
    });
    return this.finished;
  }

  // Ends the turn with a text in place of the speech.
  said(text: string) {
    if (this.finished) return;
    this.text = text;
    void this.end("text");
  }

  // Words the speaker is likely to say, for the transcription.
  hint(words: string[]) {
    if (this.finished) return;
    this.words = words;
    this.detector?.hint(words);
  }

  // The device went away, so nobody waits for the reply.
  abort() {
    if (this.finished) return;
    this.finished = Promise.resolve("closed");
    this.detector?.close();
    this.settle("closed");
  }

  private async reply(reason: string): Promise<string> {
    let reply: object;
    try {
      // Before the reply, which is recorded with the costs.
      if (this.size > 0) this.options.heard?.(this.size / 2 / this.options.rate);
      const ignored = await this.ignored(reason);
      if (ignored) {
        this.detector?.close();
        this.options.replied(ignored);
        return reason;
      }
      const transcript = (await this.transcript()).trim();
      reply = await this.options.reply(transcript, () => this.pcm());
    } catch (e) {
      console.error(e);
      this.options.failed(e instanceof Error ? e.message : String(e));
      return reason;
    }
    this.options.replied(reply);
    return reason;
  }

  private async ignored(reason: string): Promise<object | null> {
    if (!this.options.ignore || !this.detector || this.detector.words() === "unknown") return null;
    return this.options.ignore(reason);
  }

  // From the detector if it transcribes, or else from the whole recording.
  private async transcript(): Promise<string> {
    if (this.text !== null) {
      this.detector?.close();
      return this.text;
    }
    if (this.size === 0 || !this.detector) {
      this.detector?.close();
      return "";
    }
    const live = await this.detector.finish();
    this.detector.close();
    console.log({ live: live === null ? "transcribing the recording" : "transcribed by the detector" });
    return live ?? (await this.options.transcribe(pcmToWav(this.pcm().buffer, this.options.rate, 1), this.words));
  }

  private speech(): Uint8Array {
    const pcm = this.pcm();
    const at = (ms: number) => Math.floor((ms * this.options.rate) / 1000) * 2;
    const parts = (this.detector?.speeches() ?? []).map(({ startMs, endMs }) => pcm.subarray(at(startMs), endMs === undefined ? undefined : at(endMs)));
    const speech = joined(parts);
    return speech.byteLength > 0 ? speech : pcm;
  }

  private pcm(): Uint8Array<ArrayBuffer> {
    return joined(this.chunks);
  }
}

export function joined(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.byteLength;
  }
  return all;
}
