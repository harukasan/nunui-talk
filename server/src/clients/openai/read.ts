import type OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { toHiragana } from "../../aquestalk/normalize";
import type { Usage } from "../../usage";

// Reads what the code needs from a transcript, and answers the code's short
// questions, with a light model. Each resolves to null when there is none.
export interface Reader {
  // The number that was said, such as 7 for 「ななこ」.
  number(transcript: string): Promise<number | null>;
  // The one word that was answered, in hiragana, such as りんご for 「えっと、林檎！」.
  // With start, a word misheard at its start is read as the near one with it.
  word(transcript: string, start?: string): Promise<string | null>;
  // A short answer in hiragana to a question from the code.
  answer(question: string): Promise<string | null>;
}

const NUMBER =
  "ぬいぐるみが相手に数を聞きました。音声認識した相手の発話が表す数を、整数で答えてください。" +
  "「ななこ」なら7、「じゅっかい」なら10です。数を言っていなければnullにします。";
const WORD =
  "ぬいぐるみが相手にことばを聞きました（しりとりなど）。音声認識した相手の発話から、相手が答えたことばを1つ選び、" +
  "ひらがなの読みで答えてください。「えっと」「じゃあ」のような前置きや、「です」「かな」のような語尾は除きます。" +
  "ことばを答えていないときや、実際にはないことば（「ぬめいら」、ことばになっていない「ま」）のときはnullにします。";
const ANSWER =
  "ぬいぐるみの中で動くプログラムが、あなたに質問をします。答えだけを、ひらがなで短く返してください。" +
  "漢字、カタカナ、数字、記号、説明は使いません。答えられなければnullにします。";

// Speech recognition often mishears the first sound of a short word (りんご as
// いんご), so the LLM is told what the word should start with. A word that
// only sounds far from one with it (いちご for り) stays as it was said.
function startNote(start: string): string {
  return (
    `相手は「${start}」ではじまることばを答えようとしています。音声認識は、ことばの最初の音を聞きまちがえることがあります。` +
    `発話のことばが「${start}」ではじまらなくても、最初の音だけがちがう、「${start}」ではじまることば（「いんご」なら「りんご」）があれば、そのことばにします。` +
    "音が大きくちがうときは、言ったとおりのことばにします。"
  );
}

export function openAIReader(client: OpenAI, model: string, usage?: Usage): Reader {
  const ask = async <T extends z.ZodType>(
    instructions: string,
    input: string,
    value: T,
    effort: "none" | "low" = "none",
  ): Promise<z.infer<T> | null> => {
    const response = await client.responses.parse({
      model,
      instructions,
      input,
      text: { format: zodTextFormat(z.object({ value: value.nullable() }), "value") },
      // Reading needs no reasoning, and it is about half the wait without it.
      reasoning: { effort },
    });
    usage?.tokens(model, response.usage);
    const parsed = response.output_parsed as { value: z.infer<T> | null } | null;
    return parsed?.value ?? null;
  };
  return {
    number: (transcript) => ask(NUMBER, `相手の発話: ${transcript}`, z.number().int()),
    word: async (transcript, start) =>
      hiraganaOnly(await ask(start ? WORD + startNote(start) : WORD, `相手の発話: ${transcript}`, z.string())),
    // Without reasoning, the answers broke the rules of the question, such as
    // a word for しりとり that ends in ん (るすばん). With low they kept them.
    answer: async (question) => sentence(await ask(ANSWER, question, z.string(), "low")),
  };
}

const KANJI_DIGITS: Record<string, number> = {
  〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const KANJI_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

// The number written in the transcript, in digits (5です) or in kanji (二十三),
// or null when there is none or more than one, so that the LLM reads it. A
// number next to other kanji is part of a word (もう一回, 一緒, 十分, 5個),
// and is for the LLM too.
export function numberIn(transcript: string): number | null {
  const text = transcript.normalize("NFKC").replace(/(\d),(\d)/g, "$1$2");
  const numbers: number[] = [];
  for (const match of text.matchAll(/-?\d+|[〇零一二三四五六七八九十百千][〇零一二三四五六七八九十百千万]*/g)) {
    const before = text[match.index - 1] ?? "";
    const after = text[match.index + match[0].length] ?? "";
    if (/\p{Script=Han}/u.test(before + after)) return null;
    numbers.push(/\d/.test(match[0]) ? Number(match[0]) : kanjiNumber(match[0]));
  }
  return numbers.length === 1 ? numbers[0] : null;
}

function kanjiNumber(kanji: string): number {
  let total = 0;
  let section = 0;
  let digit: number | null = null;
  for (const c of kanji) {
    if (c in KANJI_DIGITS) {
      digit = (digit ?? 0) * 10 + KANJI_DIGITS[c];
    } else if (c in KANJI_UNITS) {
      section += (digit ?? 1) * KANJI_UNITS[c];
      digit = null;
    } else {
      total += (section + (digit ?? 0)) * 10000;
      section = 0;
      digit = null;
    }
  }
  return total + section + (digit ?? 0);
}

// The transcript when it is one word in katakana (ゴリラ。), in hiragana, so
// that the LLM is not asked. Hiragana may hide words around it (らっぱだよ,
// えっとりんご), and kanji needs a reading, so those are for the LLM.
export function wordIn(transcript: string): string | null {
  const parts = transcript.normalize("NFKC").split(/[\s\p{P}]+/u).filter(Boolean);
  if (parts.length !== 1 || !/^[ァ-ヶー]+$/.test(parts[0])) return null;
  return toHiragana(parts[0]);
}

// Only the hiragana and ー of the LLM's word, or null if none is left.
function hiraganaOnly(word: string | null): string | null {
  const kana = toHiragana((word ?? "").normalize("NFKC")).replace(/[^ぁ-ゖー]/g, "");
  return kana === "" ? null : kana;
}

// The LLM's answer as the nui can say it: hiragana, ー and the marks between
// phrases, or null if no kana is left. None at the ends, so that a word comes
// back as only the word (ごま, not ごま。) for the code to compare.
function sentence(answer: string | null): string | null {
  const kana = toHiragana((answer ?? "").normalize("NFKC"))
    .replace(/[!！]/g, "。")
    .replace(/\?/g, "？")
    .replace(/[^ぁ-ゖー、。？]/g, "")
    .replace(/^[、。？]+|[、。？]+$/g, "");
  return /[ぁ-ゖ]/.test(kana) ? kana : null;
}

// The number that was said: from the words if they tell, or else from the LLM.
export async function heardNumber(transcript: string, reader: Reader): Promise<number | null> {
  if (transcript === "") return null;
  return numberIn(transcript) ?? (await reader.number(transcript));
}

// The word that was answered: from the words if they are one word in kana
// (and start with start, if given), or else from the LLM.
export async function heardWord(transcript: string, reader: Reader, start?: string): Promise<string | null> {
  if (transcript === "") return null;
  const word = wordIn(transcript);
  if (word !== null && (!start || word.startsWith(start))) return word;
  return await reader.word(transcript, start);
}
