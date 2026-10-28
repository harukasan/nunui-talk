import { ACCENT, DELIMITERS, SYLLABLE, TAG, TAG_MAX_BYTES } from "./symbols";

export type TokenKind = "syllable" | "delimiter" | "accent" | "tag" | "unknown";

export interface Token {
  kind: TokenKind;
  text: string;
  // The index of the first character, counted in code points.
  at: number;
}

// Splits kana into syllables (the longest one that the table has), delimiters,
// accent marks and tags. What AquesTalk cannot read becomes "unknown".
export function tokenize(text: string): Token[] {
  const chars = Array.from(text);
  const tokens: Token[] = [];
  let i = 0;
  while (i < chars.length) {
    const c = chars[i];
    if (c === "<") {
      const end = chars.indexOf(">", i);
      const tag = chars.slice(i, end < 0 ? chars.length : end + 1).join("");
      const ok = end >= 0 && TAG.test(tag) && new TextEncoder().encode(tag).length - 2 <= TAG_MAX_BYTES;
      tokens.push({ kind: ok ? "tag" : "unknown", text: tag, at: i });
      i = end < 0 ? chars.length : end + 1;
    } else if (i + 1 < chars.length && SYLLABLE.has(c + chars[i + 1])) {
      tokens.push({ kind: "syllable", text: c + chars[i + 1], at: i });
      i += 2;
    } else {
      const kind = SYLLABLE.has(c) ? "syllable" : DELIMITERS.has(c) ? "delimiter" : c === ACCENT ? "accent" : "unknown";
      tokens.push({ kind, text: c, at: i });
      i += 1;
    }
  }
  return tokens;
}
