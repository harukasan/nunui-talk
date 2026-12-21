import { pcmToWav } from "../stt/audio";
import type { Transcriber } from "../stt/transcriber";
import type { EndDetector, EndDetectorFactory } from "./end-detector";

export interface LiveTurnOptions {
  rate: number;
  maxBytes: number;
  transcribe: Transcriber;
  // Makes the last message from the transcript, which is "" when nothing was
  // heard. It may send messages before it with `send`.
  reply: (transcript: string, send: (message: object) => void) => Promise<object>;
  // `last` is true for the last message, after which the turn is over.
  send: (message: object, last: boolean) => void;
  // Gets why the reply failed. Without it, {"error"} goes as the last message.
  failed?: (message: string) => void;
  // Called once as soon as the turn ends, with why, before the transcription.
  ended?: (reason: string) => void;
  // Gets how many seconds of audio the turn had, before the reply, for the costs.
  heard?: (seconds: number) => void;
}

// One turn of streamed speech: the PCM comes in chunks, and the turn ends when
// the speaker stops, when the device ends it (the second tap), or at maxBytes.
// Then the speech is transcribed, and `reply` makes the message that goes back.
export class LiveTurn {
  private chunks: Uint8Array[] = [];
  private size = 0;
  // Made with the first audio, so that a text turn opens no transcription.
  private detector: EndDetector | null = null;
  private words: string[] = [];
  private finished: Promise<string> | null = null;
  private text: string | null = null;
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
    if (this.size >= this.options.maxBytes) void this.end("max");
  }

  // Replies once, however many times the turn ends. Resolves to the reason.
  end(reason: string): Promise<string> {
    if (!this.finished) this.options.ended?.(reason);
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
    let message: object;
    try {
      const transcript = (await this.transcript()).trim();
      if (this.size > 0) this.options.heard?.(this.size / 2 / this.options.rate);
      message = await this.options.reply(transcript, (m) => this.options.send(m, false));
    } catch (e) {
      console.error(e);
      const error = e instanceof Error ? e.message : String(e);
      if (this.options.failed) {
        this.options.failed(error);
        return reason;
      }
      message = { error };
    }
    this.options.send(message, true);
    return reason;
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
    return live ?? (await this.options.transcribe(this.wav(), this.words));
  }

  private wav(): ArrayBuffer {
    const pcm = new Uint8Array(this.size);
    let offset = 0;
    for (const chunk of this.chunks) {
      pcm.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return pcmToWav(pcm.buffer, this.options.rate, 1);
  }
}
