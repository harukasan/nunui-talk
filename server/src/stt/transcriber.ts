import type OpenAI from "openai";

// Words that the STT model should recognize, such as the nui's name.
export const KEYWORDS = ["ぬい"];

// Words often said to the nui when it talks with somebody, and often misheard
// (ペンライト as 点ライト, 三択 as 算数). Not for listen, where a short answer
// (りす) could be heard as one of them (しりとり).
export const TALK_KEYWORDS = [
  "ペンライト",
  "カラフル",
  "光らせて",
  "しりとり",
  "じゃんけん",
  "占い",
  "クイズ",
  "三択",
  "わざ",
  "ピコルビー",
];

// A choice longer than this is a sentence, not a word to listen for.
const MAX_KEYWORD_LENGTH = 20;

// OpenAI rejects the whole request for one keyword with any of these.
const NOT_IN_KEYWORD = /[<>\r\n]/;

// KEYWORDS with more words the speaker is likely to say, each once.
export function keywordsWith(words: string[]): string[] {
  const usable = words.filter((w) => w.length <= MAX_KEYWORD_LENGTH && !NOT_IN_KEYWORD.test(w));
  return [...new Set([...KEYWORDS, ...usable])];
}

// Transcribes a WAV file. keywords are more words the speaker is likely to say.
export type Transcriber = (audio: ArrayBuffer, keywords?: string[]) => Promise<string>;

export function openAITranscriber(client: OpenAI, model: string): Transcriber {
  return async (audio, keywords = []) => {
    const file = new File([audio], "audio.wav", { type: "audio/wav" });
    const result = await client.audio.transcriptions.create({
      model,
      file,
      // In place of language, which is for the older models.
      languages: ["ja"],
      keywords: keywordsWith(keywords),
    });
    return result.text;
  };
}
