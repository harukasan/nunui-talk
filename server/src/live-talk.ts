import { pcmToWav } from "./audio";
import type { TalkResponse } from "./schema";
import type { Transcriber } from "./stt";
import type { EndDetector, EndDetectorFactory } from "./vad";

export const NOT_HEARD = "ごめんね、よく/きこえなかったよ。";

export interface LiveTalkOptions {
  rate: number;
  maxBytes: number;
  transcribe: Transcriber;
  // Passes the speech to onSpeech before the reply is complete.
  respond: (transcript: string, onSpeech: (speech: string) => void) => Promise<TalkResponse>;
  // `last` is true for the complete reply, after which the turn is over.
  send: (message: string, last: boolean) => void;
}

// One turn of a conversation over a WebSocket. The device sends PCM as binary
// messages, and the turn ends when the speaker stops, when the device sends
// "end" (the second tap), or at maxBytes. Then the speech is transcribed,
// and the reply goes back as text messages: first
// {"partial": true, "speech"} as soon as the LLM has written the speech, so that
// the nui can start speaking, and then the complete reply.
export class LiveTalk {
  private chunks: Uint8Array[] = [];
  private size = 0;
  private detector: EndDetector;
  private finished: Promise<string> | null = null;
  private settle: (reason: string) => void = () => {};
  // Resolves to why the turn ended, once it has replied or been aborted.
  readonly done = new Promise<string>((resolve) => {
    this.settle = resolve;
  });

  constructor(
    private readonly options: LiveTalkOptions,
    detectEnd: EndDetectorFactory,
  ) {
    this.detector = detectEnd(options.rate, () => void this.end("silence"));
  }

  audio(chunk: Uint8Array) {
    if (this.finished) return;
    this.chunks.push(chunk);
    this.size += chunk.byteLength;
    this.detector.append(chunk);
    if (this.size >= this.options.maxBytes) void this.end("max");
  }

  // Replies once, however many times the turn ends. Resolves to the reason.
  end(reason: string): Promise<string> {
    this.finished ??= this.reply(reason).then((r) => {
      this.settle(r);
      return r;
    });
    return this.finished;
  }

  // The device went away, so nobody waits for the reply.
  abort() {
    if (this.finished) return;
    this.finished = Promise.resolve("closed");
    this.detector.close();
    this.settle("closed");
  }

  private async reply(reason: string): Promise<string> {
    let message: string;
    try {
      const transcript = (await this.transcript()).trim();
      const reply: TalkResponse =
        transcript === ""
          ? { transcript, speech: NOT_HEARD, code: null, seconds: null, stop: false }
          : await this.options.respond(transcript, (speech) =>
              this.options.send(JSON.stringify({ partial: true, speech }), false),
            );
      message = JSON.stringify(reply);
    } catch (e) {
      console.error(e);
      message = JSON.stringify({ error: e instanceof Error ? e.message : String(e) });
    }
    this.options.send(message, true);
    return reason;
  }

  // From the detector if it transcribes, or else from the whole recording.
  private async transcript(): Promise<string> {
    if (this.size === 0) {
      this.detector.close();
      return "";
    }
    const live = await this.detector.finish();
    this.detector.close();
    console.log({ live: live === null ? "transcribing the recording" : "transcribed by the detector" });
    return live ?? (await this.options.transcribe(this.wav()));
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
