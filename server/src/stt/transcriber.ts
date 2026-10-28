import type OpenAI from "openai";
import type { Timings } from "../timing";

// Words that the STT model should recognize, such as the nui's name.
export const KEYWORDS = ["ぬい"];

// Transcribes a WAV file.
export type Transcriber = (audio: ArrayBuffer) => Promise<string>;

// Transcribes 16-bit PCM from a stream, up to maxBytes.
export type StreamTranscriber = (
  body: ReadableStream<Uint8Array>,
  rate: number,
  maxBytes: number,
  timings: Timings,
) => Promise<string>;

export class AudioTooLarge extends Error {}

export function openAITranscriber(client: OpenAI, model: string): Transcriber {
  return async (audio) => {
    const file = new File([audio], "audio.wav", { type: "audio/wav" });
    const result = await client.audio.transcriptions.create({
      model,
      file,
      language: "ja",
      keywords: KEYWORDS,
    });
    return result.text;
  };
}
