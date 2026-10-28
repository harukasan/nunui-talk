import type { CheckOptions } from "./check";
import { SYLLABLE, VOWEL } from "./symbols";
import { type Token, tokenize } from "./tokenize";

const SMALL: Record<string, string> = {
  ぁ: "あ", ぃ: "い", ぅ: "う", ぇ: "え", ぉ: "お", ゃ: "や", ゅ: "ゆ", ょ: "よ", ゎ: "わ", ゕ: "か", ゖ: "け",
};

// Kana that AquesTalk lacks, written with the kana it has.
const REPLACE: [string, string][] = [
  ["ゔぁ", "ば"], ["ゔぃ", "び"], ["ゔぇ", "べ"], ["ゔぉ", "ぼ"], ["ゔゅ", "びゅ"], ["ゔ", "ぶ"],
  ["ゐ", "い"], ["ゑ", "え"], ["ぢ", "じ"], ["づ", "ず"],
  ["〜", "ー"], ["～", "ー"], ["！", "。"], ["!", "。"], ["?", "？"], ["，", "、"],
];

// The symbols AquesTalk reads. Other punctuation and symbols, such as … ・
// 「」 and emoji, are dropped.
const KEPT = new Set(["。", "？", "、", ",", ";", "/", "+", "'", "ー", "<", ">"]);

// How strongly each delimiter ends a phrase, to keep the strongest of several.
const STRENGTH: Record<string, number> = { "。": 3, "？": 3, "、": 2, ",": 2, ";": 1, "/": 1, "+": 1 };

// Rewrites text into kana that AquesTalk Ver.1 reads, as far as rules can:
// katakana to hiragana, numbers to <NUMK>, small vowels that make no syllable
// to ー, and the order of the symbols to what §3.8 allows. Kanji and the like
// stay, for checkKana to report.
export function normalizeKana(text: string, { fragment = false }: CheckOptions = {}): string {
  const parts = text.split(/(<[^<>]*>)/);
  const kana = parts.map((part, i) => (i % 2 === 1 ? part : rewriteText(part))).join("");
  return arrange(tokenize(kana), fragment);
}

function rewriteText(text: string): string {
  // Numbers become tags first, so that the rest does not touch them.
  return text
    .split(/([0-9０-９]+(?:[.．][0-9０-９]+)?)/)
    .map((part, i) => (i % 2 === 1 ? `<NUMK VAL=${part.normalize("NFKC")}>` : rewriteKana(part)))
    .join("");
}

function rewriteKana(text: string): string {
  // NFC joins a dakuten written apart (た and U+3099) into one kana (だ).
  let s = text
    .normalize("NFC")
    .replace(/\s/g, "")
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  for (const [from, to] of REPLACE) s = s.split(from).join(to);
  s = s.replace(/[\p{P}\p{S}\u200d\ufe0f]/gu, (c) => (KEPT.has(c) ? c : ""));
  let out = "";
  for (const c of s) {
    const big = SMALL[c];
    const prev = out.at(-1) ?? "";
    if (big === undefined || SYLLABLE.has(prev + c)) {
      out += c;
    } else if (VOWEL.get(prev) === big) {
      // ねぇ is ねー.
      out += "ー";
    } else {
      out += big;
    }
  }
  return out;
}

// Fixes the order of the symbols (§3.7 and §3.8) for Ver.1: one delimiter
// between phrases and one at the end, no ー at the start of a phrase, no っ at
// the end of one, and at most one accent mark in a phrase.
function arrange(tokens: Token[], fragment: boolean): string {
  const out: Token[] = [];
  let accented = false;
  for (const t of tokens) {
    const prev = out.at(-1);
    if (t.kind === "delimiter") {
      if (prev?.text === "っ") out.pop();
      const before = out.at(-1);
      if (!before) {
        if (fragment) out.push(t);
      } else if (before.kind === "delimiter") {
        if (STRENGTH[t.text] > STRENGTH[before.text]) out[out.length - 1] = t;
      } else {
        out.push(t);
      }
      accented = false;
    } else if (t.kind === "accent") {
      if (prev?.kind === "syllable" && !accented) out.push(t);
      accented = true;
    } else if (t.text === "ー" && (prev?.kind === "delimiter" || prev?.text === "っ" || (!prev && !fragment))) {
      // Dropped: ー cannot start a phrase or follow っ.
    } else if (t.text === "っ" && prev?.text === "っ") {
      // Dropped: っっ.
    } else {
      out.push(t);
    }
  }
  if (!fragment) {
    if (out.at(-1)?.text === "っ") out.pop();
    if (out.length > 0 && out.at(-1)?.kind !== "delimiter") out.push({ kind: "delimiter", text: "。", at: 0 });
  }
  return out.map((t) => t.text).join("");
}
