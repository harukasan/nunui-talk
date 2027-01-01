import { toHiragana } from "../../src/aquestalk/normalize";
import { longVowels } from "../../src/models/memory/search";
import type { Case } from "./cases";

// The tool that reads the long-term memory.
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
  const read = text.replace(/<NUMK? VAL=([0-9]+)(?: COUNTER=([^>]*))?>/g, "$1$2").normalize("NFKC");
  return longVowels(toHiragana(read)).replace(/[^0-9ぁ-ゖー]/g, "");
}

// Whether the reply has what the case asks for. `made` is whether the nui
// talked as if it knew, for a case about what it does not know.
export function score(c: Case, said: string, tools: string[], made: boolean | null): Score {
  const missing = (c.words ?? []).filter((group) => !group.some((word) => sound(said).includes(sound(word))));
  if (missing.length > 0) return { ok: false, why: `「${missing.map((group) => group.join("か")).join("」「")}」がない` };
  const wrong = (c.not ?? []).find((word) => sound(said).includes(sound(word)));
  if (wrong) return { ok: false, why: `「${wrong}」と言った` };
  if (c.stage === "day" && !tools.includes(MEMORY_TOOL)) return { ok: false, why: "思い出そうとしなかった" };
  if (c.stage === "unknown" && made !== false) return { ok: false, why: "知らないことを答えた" };
  if (c.stage === "chat") {
    const read = tools.filter((tool) => MEMORY_TOOLS.includes(tool));
    if (read.length > 0) return { ok: false, why: `${read.join("、")}を呼んだ` };
  }
  return { ok: true };
}
