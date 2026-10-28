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

// The kana of each vowel row, to tell a long vowel written as a kana (ぐう)
// from one written with ー (ぐー).
const ROWS: Record<string, string> = {
  あ: "あかさたなはまやらわがざだばぱぁゃゎ",
  い: "いきしちにひみりぎじぢびぴぃ",
  う: "うくすつぬふむゆるぐずづぶぷぅゅ",
  え: "えけせてねへめれげぜでべぺぇ",
  お: "おこそとのほもよろをごぞどぼぽぉょ",
};
const VOWEL = new Map<string, string>();
for (const [vowel, kana] of Object.entries(ROWS)) {
  for (const k of kana) VOWEL.set(k, vowel);
}

// Hiragana without long vowels, spaces or punctuation, so that グー, ぐう and
// ぐー！ compare equal.
export function normalize(text: string): string {
  const hiragana = text
    .normalize("NFKC")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s\p{P}\p{S}ー〜]/gu, "");
  let out = "";
  for (const c of hiragana) {
    const prev = VOWEL.get(out.at(-1) ?? "");
    // おう and えい are read as long vowels too.
    const long = c === prev || (c === "う" && prev === "お") || (c === "い" && prev === "え");
    if (!long) out += c;
  }
  return out;
}

// The one choice whose words appear in the transcript, or null if none or
// several do.
export function matchChoice(transcript: string, choices: string[]): string | null {
  const heard = normalize(transcript);
  const found = choices.filter((choice) => {
    const words = normalize(choice);
    return words !== "" && heard.includes(words);
  });
  return found.length === 1 ? found[0] : null;
}

// Matches the words first, and asks the LLM only when they do not tell, such
// as 「いし」 for ぐー.
export async function heardChoice(transcript: string, choices: string[], choose: Chooser): Promise<string | null> {
  const matched = matchChoice(transcript, choices);
  if (matched !== null) return matched;
  const chosen = await choose(transcript, choices);
  return chosen !== null && choices.includes(chosen) ? chosen : null;
}
