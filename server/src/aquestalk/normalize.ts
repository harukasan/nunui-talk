import type { Edges } from "./check";
import { ACCENT, DELIMITERS, ENDINGS, SYLLABLE, VOWEL } from "./symbols";
import { type Token, tokenize } from "./tokenize";

const SMALL: Record<string, string> = {
  ぁ: "あ", ぃ: "い", ぅ: "う", ぇ: "え", ぉ: "お", ゃ: "や", ゅ: "ゆ", ょ: "よ", ゎ: "わ", ゕ: "か", ゖ: "け",
};

// Kana that AquesTalk lacks, written with the kana it has.
const KANA: [string, string][] = [
  ["ゔぁ", "ば"], ["ゔぃ", "び"], ["ゔぇ", "べ"], ["ゔぉ", "ぼ"], ["ゔゅ", "びゅ"], ["ゔ", "ぶ"],
  ["ゐ", "い"], ["ゑ", "え"], ["ぢ", "じ"], ["づ", "ず"],
];

// Symbols that AquesTalk writes another way. The text is NFKC by then, so ！
// is ! and ～ is ~.
const SYMBOLS: [string, string][] = [["〜", "ー"], ["~", "ー"], ["!", "。"], ["?", "？"]];

// The symbols AquesTalk reads. Other punctuation and symbols, such as … ・
// 「」 and emoji, are dropped.
const KEPT = new Set([...DELIMITERS.keys(), ACCENT, "ー"]);

// Numbers, times (3:00) and negative numbers, outside tags.
export const NUMBER = /((?<![0-9])-?[0-9]{1,2}:[0-9]{2}|(?<![0-9])-?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?)/;

// Rewrites text into kana that AquesTalk Ver.1 reads, as far as rules can:
// katakana to hiragana, numbers to <NUMK>, small vowels that make no syllable
// to ー, and the order of the symbols to what §3.8 allows. Kanji and the like
// stay, for checkKana to report. With an edge off, the start or the end is
// left as it is, for a part of a string put together at run time.
export function normalizeKana(text: string, edges: Edges = {}): string {
  const parts = text.split(/(<[^<>]*>)/);
  const kana = parts.map((part, i) => (i % 2 === 1 ? part : rewriteText(part))).join("");
  return breakLong(arrange(tokenize(kana), edges));
}

function rewriteText(text: string): string {
  return combineDakuten(text)
    .normalize("NFKC")
    .split(NUMBER)
    .map((part, i) => (i % 2 === 1 ? numberTags(part) : rewriteSymbols(part)))
    .join("");
}

// ゛ and ゜ are written apart from the kana; NFC and NFKC join them only as
// the combining marks.
function combineDakuten(text: string): string {
  return text.replace(/\u309b/g, "\u3099").replace(/\u309c/g, "\u309a");
}

function numberTags(number: string): string {
  const time = /^-?([0-9]+):([0-9]+)$/.exec(number);
  if (time) {
    const minutes = Number(time[2]);
    return `<NUMK VAL=${Number(time[1])} COUNTER=じ>${minutes > 0 ? `<NUMK VAL=${minutes} COUNTER=ふん>` : ""}`;
  }
  const minus = number.startsWith("-");
  return `${minus ? "まいなす" : ""}<NUMK VAL=${number.replace(/[-,]/g, "")}>`;
}

function rewriteSymbols(text: string): string {
  const s = replaceAll(toHiragana(text.replace(/\s/g, "")), [...KANA, ...SYMBOLS]);
  return fixSmall(s.replace(/[\p{P}\p{S}]|\u200d|\ufe0f/gu, (c) => (KEPT.has(c) ? c : "")));
}

export function toHiragana(text: string): string {
  return text.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

function replaceAll(text: string, pairs: [string, string][]): string {
  let s = text;
  for (const [from, to] of pairs) s = s.split(from).join(to);
  return s;
}

// A small kana that makes no syllable with the one before: a small vowel
// after the same vowel is ー (ねぇ is ねー), and any other is written large.
function fixSmall(text: string): string {
  let out = "";
  for (const c of text) {
    const big = SMALL[c];
    const prev = out.at(-1) ?? "";
    if (big === undefined || SYLLABLE.has(prev + c)) out += c;
    else if (VOWEL.get(prev) === big) out += "ー";
    else out += big;
  }
  return out;
}

// The most morae between two of 。, ？ and 、 that the chip is given. It answers
// E204 and says nothing when there are too many: 33 were read, and 52 and 90
// were not. The specification tells no number.
export const MAX_MORAE = 30;

// Writes 、 for a delimiter without a pause (/) where the kana would go on for
// more than MAX_MORAE. A phrase that is longer by itself stays as it is.
export function breakLong(kana: string): string {
  const tokens = tokenize(kana);
  let morae = 0;
  // The last delimiter without a pause, and the morae up to it.
  let last: { token: Token; morae: number } | null = null;
  for (const t of tokens) {
    if (t.kind === "delimiter") {
      if ((DELIMITERS.get(t.text) ?? 0) > 1) {
        morae = 0;
        last = null;
      } else {
        last = { token: t, morae };
      }
      continue;
    }
    morae += moraeOf(t);
    if (morae > MAX_MORAE && last) {
      last.token.text = "、";
      morae -= last.morae;
      last = null;
    }
  }
  return tokens.map((t) => t.text).join("");
}

// A digit is read as up to four morae (ひゃく, じゅー), and most as three.
function moraeOf(t: Token): number {
  if (t.kind === "accent") return 0;
  const digits = t.text.match(/[0-9]/g)?.length ?? 0;
  const counter = /COUNTER=([^>]*)/.exec(t.text)?.[1].length ?? 0;
  return digits > 0 ? digits * 3 + counter : 1;
}

// Fixes the order of the symbols (§3.7 and §3.8) for Ver.1: one delimiter
// between phrases, no ー at the start of a phrase, no っ at the end of one, at
// most one accent mark in a phrase, and 。, ？ or 、 at the end.
function arrange(tokens: Token[], { start = true, end = true }: Edges): string {
  const out: Token[] = [];
  let accented = false;
  for (const t of tokens) {
    const prev = out.at(-1);
    if (t.kind === "delimiter") {
      if (prev?.text === "っ") out.pop();
      const before = out.at(-1);
      if (!before) {
        if (!start) out.push(t);
      } else if (before.kind === "delimiter") {
        if ((DELIMITERS.get(t.text) ?? 0) > (DELIMITERS.get(before.text) ?? 0)) out[out.length - 1] = t;
      } else {
        out.push(t);
      }
      accented = false;
    } else if (t.kind === "accent") {
      if (prev?.kind === "syllable" && !accented) {
        out.push(t);
        accented = true;
      }
    } else if (t.text === "ー" && (prev?.kind === "delimiter" || prev?.text === "っ" || (!prev && start))) {
      // Dropped: ー cannot start a phrase or follow っ.
    } else if (t.text === "っ" && prev?.text === "っ") {
      // Dropped: っっ.
    } else {
      out.push(t);
    }
  }
  if (end && out.length > 0) {
    if (out.at(-1)?.text === "っ") out.pop();
    const last = out.at(-1);
    const ending: Token = { kind: "delimiter", text: "。", at: 0 };
    if (last?.kind !== "delimiter") out.push(ending);
    else if (!ENDINGS.has(last.text)) out[out.length - 1] = ending;
  }
  return out.map((t) => t.text).join("");
}
