import type OpenAI from "openai";
import type { Timings } from "../timing";

// Words that the STT model should recognize, such as the nui's name.
export const KEYWORDS = ["ぬい"];

// A choice longer than this is a sentence, not a word to listen for.
const MAX_KEYWORD_LENGTH = 20;

// KEYWORDS with more words the speaker is likely to say, each once.
export function keywordsWith(words: string[]): string[] {
  return [...new Set([...KEYWORDS, ...words.filter((w) => w.length <= MAX_KEYWORD_LENGTH)])];
}

// Transcribes a WAV file. keywords are more words the speaker is likely to say.
export type Transcriber = (audio: ArrayBuffer, keywords?: string[]) => Promise<string>;

// Transcribes 16-bit PCM from a stream, up to maxBytes.
export type StreamTranscriber = (
  body: ReadableStream<Uint8Array>,
  rate: number,
  maxBytes: number,
  timings: Timings,
) => Promise<string>;

export class AudioTooLarge extends Error {}

export function openAITranscriber(client: OpenAI, model: string): Transcriber {
  return async (audio, keywords = []) => {
    const file = new File([audio], "audio.wav", { type: "audio/wav" });
    const result = await client.audio.transcriptions.create({
      model,
      file,
      language: "ja",
      keywords: keywordsWith(keywords),
    });
    return result.text;
  };
}
