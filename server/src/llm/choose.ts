import type OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

// Asks the LLM which of the choices the speaker meant. Resolves to null for
// none of them.
export type Chooser = (transcript: string, choices: string[]) => Promise<string | null>;

const INSTRUCTIONS =
  "ぬいぐるみが相手に質問をして、選択肢から答えてもらいました。音声認識した相手の発話が、どの選択肢を選んだかを答えてください。" +
  "言い換え（「いし」なら「ぐー」）や聞き間違いも考えます。どれも選んでいなければnullにします。";

export function openAIChooser(client: OpenAI, model: string): Chooser {
  return async (transcript, choices) => {
    const Choice = z.object({ choice: z.enum(choices as [string, ...string[]]).nullable() });
    const response = await client.responses.parse({
      model,
      instructions: INSTRUCTIONS,
      input: `選択肢: ${JSON.stringify(choices)}\n相手の発話: ${transcript}`,
      text: { format: zodTextFormat(Choice, "choice") },
    });
    return response.output_parsed?.choice ?? null;
  };
}

// The kana of each vowel row, to write ー as the kana it is read as.
const ROWS: Record<string, string> = {
  あ: "あかさたなはまやらわがざだばぱぁゃゎ",
  い: "いきしちにひみりぎじぢびぴぃ",
  う: "うくすつぬふむゆるぐずづぶぷぅゅ",
  え: "えけせてねへめれげぜでべぺぇ",
  お: "おこそとのほもよろをごぞどぼぽぉょ",
};
// ー after え and お is usually written い and う (せんせい, おとうさん).
const LONG: Record<string, string> = { あ: "あ", い: "い", う: "う", え: "い", お: "う" };
const LONG_KANA = new Map<string, string>();
for (const [vowel, kana] of Object.entries(ROWS)) {
  for (const k of kana) LONG_KANA.set(k, LONG[vowel]);
}

// Hiragana without spaces or punctuation, and ー written as a kana, so that
// グー！ and ぐう compare equal.
export function normalize(text: string): string {
  const hiragana = text
    .normalize("NFKC")
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s\p{P}\p{S}〜]/gu, "");
  let out = "";
  for (const c of hiragana) {
    out += c === "ー" ? (LONG_KANA.get(out.at(-1) ?? "") ?? "") : c;
  }
  return out;
}

// The choice that is all that was said, or null. A choice that is only a part
// of it (ぐーじゃない, はいいろ) is for the LLM to judge.
export function matchChoice(transcript: string, choices: string[]): string | null {
  const heard = normalize(transcript);
  return choices.find((choice) => heard !== "" && normalize(choice) === heard) ?? null;
}

// Matches the words first, and asks the LLM when they do not tell, such as
// 「いし」 for ぐー or 「ぐーじゃない」.
export async function heardChoice(transcript: string, choices: string[], choose: Chooser): Promise<string | null> {
  const matched = matchChoice(transcript, choices);
  if (matched !== null) return matched;
  const chosen = await choose(transcript, choices);
  return chosen !== null && choices.includes(chosen) ? chosen : null;
}
