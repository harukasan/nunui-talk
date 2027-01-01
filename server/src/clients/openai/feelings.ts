import type OpenAI from "openai";
import { type Feeling, FEELINGS, type Feelings, type Mood, MOODS } from "../../models/conversation/feelings";
import type { ResponseUsage, Usage } from "../../usage";

// Tells how the speaker feels and the mood of the nui from what was said.
// context is the last turns, with the mood that the nui was in (lastTurns).
export type FeelingsReader = (transcript: string, context: string | null) => Promise<Feelings>;

// The only model of the Decisions API, which picks an answer without writing.
const MODEL = "gpt-6-luna";
// The reply waits for this, so a slow answer is left out. From a computer in
// Japan it took 0.47 s at most, but in production more than 0.6 s.
const TIMEOUT_MS = 2000;

const FEELING_CHOICES: Record<Feeling, string> = {
  ふつう: "気持ちがはっきりしない。質問、頼みごと、ふつうのあいさつ",
  うれしい: "うれしい、楽しい、感謝している、ぬいをほめている",
  ふざけている: "冗談、だじゃれ、まねっこ、大げさな言い方で遊んでいる",
  つかれた: "つかれている、ねむい",
  しずんでいる: "かなしい、くやしい、さびしい、落ちこんでいる",
  こまっている: "こまっている、不安、どうしたらいいかわからない",
  おこっている: "おこっている、いらいらしている、ぬいに文句を言っている",
};
const MOOD_CHOICES: Record<Mood, string> = {
  のんびり: "いつもの気分。ほかに当てはまらない",
  ごきげん: "ほめられた、お礼を言われた、相手がうれしそう。ほめられたあと、しばらく続く",
  はりきり: "ペンライトやチャイムなどの頼みごとをされた、自分の体やコンピューターや科学のことを聞かれた",
  ふざけ: "相手がふざけている、ねこやロボットなどのまねや冗談を頼まれた、ひまそうにしている、楽しいやりとりが続いている",
  しんぱい: "相手がつかれている、しずんでいる、こまっている、おこっている",
};

// Of QUESTIONS. Count it up when a question, a choice or a level changes.
const VERSION = 2;
// From the lowest, which is 1 in the record.
const BRIGHTNESS_LEVELS = {
  とても暗い: "深くかなしんでいる、つらい、絶望している",
  暗い: "落ちこんでいる、不安、いらいらしている",
  ふつう: "明るくも暗くもない。質問や頼みごと",
  明るい: "うれしい、楽しい、ほっとしている",
  とても明るい: "大よろこびしている、感激している",
};
const ENERGY_LEVELS = {
  とても低い: "へとへと、ねむい、話すのもつらそう",
  低い: "つかれている、静か、しんみりしている",
  ふつう: "落ちついている。質問や頼みごと",
  高い: "はずんでいる、わくわくしている、強く言っている",
  とても高い: "大はしゃぎしている、さけんでいる、はげしくおこっている",
};

const choicesOf = (choices: Record<string, string>) => Object.entries(choices).map(([value, description]) => ({ value, description }));
const levelsOf = (levels: Record<string, string>) => Object.entries(levels).map(([label, description]) => ({ label, description }));
const QUESTIONS = [
  {
    type: "choice",
    name: "feeling",
    instructions: "最後の「相手の発話」を言ったときの、相手の気持ちはどれですか。言葉と会話の流れから読みとり、はっきりしなければ「ふつう」にします。",
    choices: choicesOf(FEELING_CHOICES),
  },
  {
    type: "choice",
    name: "mood",
    instructions:
      "「ぬい」は、おしゃべりするぬいぐるみです。最後の「相手の発話」に返事をするとき、ぬいの気分はどれですか。直前のやりとりにぬいの気分があれば、その続きから考えます。相手がつかれている、しずんでいる、こまっている、おこっているときは、すぐ「しんぱい」になります。",
    choices: choicesOf(MOOD_CHOICES),
  },
  {
    type: "score",
    name: "brightness",
    instructions: "最後の「相手の発話」を言ったときの、相手の気持ちはどのくらい明るいですか。言葉と会話の流れから読みとり、はっきりしなければ「ふつう」にします。",
    levels: levelsOf(BRIGHTNESS_LEVELS),
  },
  {
    type: "score",
    name: "energy",
    instructions:
      "最後の「相手の発話」を言ったときの、相手の元気さはどのくらいですか。気持ちが明るいか暗いかとは別に考えます。言葉と会話の流れから読みとり、はっきりしなければ「ふつう」にします。",
    levels: levelsOf(ENERGY_LEVELS),
  },
];

interface Decisions {
  answers: {
    type: string;
    name: string;
    choice?: string;
    // The mean of the levels, which count from 0, by their probabilities.
    score?: number;
    probabilities?: { value: string | number; probability: number }[];
  }[];
  usage?: ResponseUsage | null;
}

export function openAIFeelingsReader(client: OpenAI, usage?: Usage): FeelingsReader {
  return async (transcript, context) => {
    // The SDK does not know the Decisions API yet.
    const response = await client.post<Decisions>("/decisions", {
      body: {
        model: MODEL,
        input: `${context ? `${context}\n\n` : ""}相手の発話: ${transcript}`,
        questions: QUESTIONS,
      },
      timeout: TIMEOUT_MS,
      maxRetries: 0,
    });
    // Its output is free.
    if (response.usage) usage?.tokens(MODEL, { ...response.usage, output_tokens: 0 });
    return {
      feeling: chosen(response, "feeling", FEELINGS),
      mood: chosen(response, "mood", MOODS),
      feelingsReading: {
        version: VERSION,
        feeling: probabilities(response, "feeling", FEELINGS),
        mood: probabilities(response, "mood", MOODS),
        brightness: level(response, "brightness"),
        energy: level(response, "energy"),
      },
    };
  };
}

// The choice of a question, which may be refused.
function chosen<T extends string>({ answers }: Decisions, name: string, values: readonly T[]): T {
  const answer = answers.find((a) => a.name === name);
  const value = values.find((v) => v === answer?.choice);
  if (value === undefined) throw new Error(`no ${name}: ${answer?.type ?? "not answered"}`);
  return value;
}

function probabilities<T extends string>({ answers }: Decisions, name: string, values: readonly T[]): Partial<Record<T, number>> {
  const told = answers.find((a) => a.name === name)?.probabilities ?? [];
  const known: Partial<Record<T, number>> = {};
  for (const value of values) {
    const probability = told.find((p) => p.value === value)?.probability;
    if (probability !== undefined) known[value] = rounded(probability);
  }
  return known;
}

// The reply does not need it, so the feelings are still told without it.
function level({ answers }: Decisions, name: string): number | null {
  const score = answers.find((a) => a.name === name)?.score;
  return score === undefined ? null : rounded(score + 1);
}

const rounded = (n: number) => Math.round(n * 1000) / 1000;
