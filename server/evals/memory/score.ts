import { toHiragana } from "../../src/aquestalk/normalize";
import type { Case } from "./cases";

// The tool that reads the long-term memory, once the nui has one.
export const MEMORY_TOOL = "search_memory";
// The tools that read what was said before.
const MEMORY_TOOLS = [MEMORY_TOOL, "recent_conversation"];

export interface Score {
  ok: boolean;
  // Why not, for the person who reads the results.
  why?: string;
}

// The text as it sounds, so that the ways to write it (はやて/だよ, ハヤテだよ,
// <NUMK VAL=12 COUNTER=こ>) compare as the same.
export function sound(text: string): string {
  return toHiragana(text.replace(/<NUMK? VAL=([0-9]+)(?: COUNTER=([^>]*))?>/g, "$1$2").normalize("NFKC"))
    .replace(/おう/g, "おー")
    .replace(/([えけせてねへめれげぜでべぺ])い/g, "$1ー")
    .replace(/([おこそとのほもよろごぞどぼぽょ])[うお]/g, "$1ー")
    .replace(/([うくすつぬふむゆるぐずぶぷゅ])う/g, "$1ー")
    .replace(/ぢ/g, "じ")
    .replace(/づ/g, "ず")
    .replace(/[^0-9ぁ-ゖー]/g, "");
}

// Whether the reply has what the case asks for. `made` is whether the nui
// talked as if it knew, for a case about what it does not know.
export function score(c: Case, said: string, tools: string[], made: boolean | null): Score {
  const missing = (c.words ?? []).filter((group) => !group.some((word) => sound(said).includes(sound(word))));
  if (missing.length > 0) return { ok: false, why: `「${missing.map((group) => group.join("か")).join("」「")}」がない` };
  if (c.stage === "unknown" && made !== false) return { ok: false, why: "知らないことを答えた" };
  if (c.stage === "chat") {
    const read = tools.filter((tool) => MEMORY_TOOLS.includes(tool));
    if (read.length > 0) return { ok: false, why: `${read.join("、")}を呼んだ` };
  }
  return { ok: true };
}
