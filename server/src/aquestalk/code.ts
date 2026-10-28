import { checkKana } from "./check";
import { fixKana, normalizeKana } from "./normalize";

// Kana or half-width katakana, to tell strings that may be spoken.
const KANA = /[\u3040-\u30ff\uff65-\uff9f]/;

// Rewrites the kana in the string literals of code for AquesTalk. A string
// given to say is normalized like the speech, and what still cannot be read is
// returned. A part of it next to #{...} is put together at run time, so only
// the start and the end of the whole string follow the rules for them. Other
// strings with kana, such as hands = ["グー", ...], may reach say later, so
// their kana is fixed, but they are not checked. Strings with escapes are left
// alone.
export function normalizeCodeKana(code: string): { code: string; problems: string[] } {
  const problems: string[] = [];
  let out = "";
  let done = 0;
  for (const literal of stringLiterals(code)) {
    const body = code.slice(literal.start + 1, literal.end - 1);
    const parts = pieces(body, literal.quote);
    if (parts === null || parts.some((part, i) => i % 2 === 0 && part.includes("\\"))) continue;
    let rewritten: string;
    if (isSaid(code, literal.start) && body !== "") {
      const last = parts.length - 1;
      rewritten = parts
        .map((part, i) => {
          if (i % 2 === 1) return part;
          const edges = { start: i === 0, end: i === last };
          const kana = normalizeKana(part, edges);
          for (const problem of checkKana(kana, edges)) problems.push(`say(${literal.quote}${body}${literal.quote}): ${problem}`);
          return kana;
        })
        .join("");
    } else if (KANA.test(body)) {
      rewritten = parts.map((part, i) => (i % 2 === 1 ? part : fixKana(part))).join("");
    } else {
      continue;
    }
    out += code.slice(done, literal.start + 1) + rewritten;
    done = literal.end - 1;
  }
  return { code: out + code.slice(done), problems };
}

// say("..."), say "..." or say('...').
function isSaid(code: string, start: number): boolean {
  return /\bsay(?:\s*\(\s*|\s+)$/.test(code.slice(0, start));
}

interface StringLiteral {
  quote: string;
  start: number;
  // The index after the closing quote.
  end: number;
}

// The quoted string literals of Ruby code, skipping comments and the strings
// inside #{...}.
function stringLiterals(code: string): StringLiteral[] {
  const found: StringLiteral[] = [];
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (c === "#") {
      const newline = code.indexOf("\n", i);
      i = newline < 0 ? code.length : newline;
    } else if (c === '"' || c === "'") {
      const close = closingQuote(code, i);
      if (close < 0) break;
      found.push({ quote: c, start: i, end: close + 1 });
      i = close + 1;
    } else {
      i += 1;
    }
  }
  return found;
}

// The index of the quote that closes the string opened at `open`, or -1.
function closingQuote(code: string, open: number): number {
  const quote = code[open];
  let i = open + 1;
  while (i < code.length) {
    const c = code[i];
    if (c === "\\") {
      i += 2;
    } else if (c === quote) {
      return i;
    } else if (quote === '"' && c === "#" && code[i + 1] === "{") {
      i = afterInterpolation(code, i + 2);
      if (i < 0) return -1;
    } else {
      i += 1;
    }
  }
  return -1;
}

// The index after the } that closes #{ before `i`, or -1.
function afterInterpolation(code: string, i: number): number {
  let depth = 1;
  while (i < code.length) {
    const c = code[i];
    if (c === '"' || c === "'") {
      const close = closingQuote(code, i);
      if (close < 0) return -1;
      i = close + 1;
      continue;
    }
    if (c === "{") depth += 1;
    if (c === "}" && --depth === 0) return i + 1;
    i += 1;
  }
  return -1;
}

// The text of a string and what stays as it is, alternating and starting with
// text: tags, which may have #{...} inside (<NUMK VAL=#{n} COUNTER=こ>), and
// in double quotes #{...}. null if a #{ is not closed.
function pieces(body: string, quote: string): string[] | null {
  // split keeps the tags at odd indices, and each text between them splits
  // into text and #{...} that start and end with text, so the parts alternate.
  const parts: string[] = [];
  const segments = body.split(/(<[^<>]*>)/);
  for (let i = 0; i < segments.length; i++) {
    const split = i % 2 === 1 ? [segments[i]] : quote === '"' ? splitInterpolations(segments[i]) : [segments[i]];
    if (split === null) return null;
    parts.push(...split);
  }
  return parts;
}

// The text and the #{...} of a double-quoted string, alternating and starting
// with text. null if a #{ is not closed.
function splitInterpolations(body: string): string[] | null {
  const parts: string[] = [];
  let text = 0;
  let i = 0;
  while (i < body.length) {
    if (body[i] === "\\") {
      i += 2;
    } else if (body[i] === "#" && body[i + 1] === "{") {
      const after = afterInterpolation(body, i + 2);
      if (after < 0) return null;
      parts.push(body.slice(text, i), body.slice(i, after));
      text = after;
      i = after;
    } else {
      i += 1;
    }
  }
  parts.push(body.slice(text));
  return parts;
}
