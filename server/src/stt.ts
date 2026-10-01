import type OpenAI from "openai";

// Words that the STT model should recognize, such as the nui's name.
export const KEYWORDS = ["ぬい", "ブザー"];

export type Transcriber = (audio: ArrayBuffer) => Promise<string>;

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
