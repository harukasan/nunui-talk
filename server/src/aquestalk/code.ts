import { checkKana } from "./check";
import { normalizeKana } from "./normalize";
import { findSayStrings } from "./say-strings";

// Stands for a #{...} while a say string is split at its tags.
const KEPT = String.fromCodePoint(0xe000);

// Rewrites the kana of the strings given to say in code for AquesTalk, as the
// speech, and returns what still cannot be read. A part of a string next to
// #{...} is put together at run time, so only the start and the end of the
// whole string follow the rules for them, and a tag keeps the #{...} inside
// it (<NUMK VAL=#{n}>). Other strings are left alone: one may be compared with
// what listen heard, which keeps its kanji and katakana. Strings with escapes,
// and code that does not parse, are left alone too.
export async function normalizeCodeKana(code: string): Promise<{ code: string; problems: string[] }> {
  const strings = await findSayStrings(code);
  if (strings === null) return { code, problems: [] };
  const bytes = new TextEncoder().encode(code);
  const decoder = new TextDecoder();
  const text = (start: number, end: number) => decoder.decode(bytes.subarray(start, end));
  const problems: string[] = [];
  let out = "";
  let done = 0;
  for (const s of strings.sort((a, b) => a.start - b.start)) {
    // A say inside the #{...} of another stays with it.
    if (s.start < done || s.escaped) continue;
    out += text(done, s.start) + rewriteSay(s.start, s.end, s.keep, text, problems);
    done = s.end;
  }
  return { code: out + text(done, bytes.length), problems };
}

// The most bytes of kana that the nui says at a time (Voice::MAX_BYTES in
// firmware/app/lib/nui/voice.rb).
export const MAX_SAY_BYTES = 1023;

// The say strings of code that are longer than the nui says at a time, as
// "<the start of the string>: <bytes>", counting the bytes that are known
// before it runs: all but the #{...}. Run it on code that normalizeCodeKana
// rewrote, as the nui gets it. A string with escapes, which its bytes in the
// code do not tell (Voice.normalize drops a newline), is left to the
// simulator, which counts it as it runs.
export async function longSayStrings(code: string): Promise<string[]> {
  const strings = await findSayStrings(code);
  if (strings === null) return [];
  const bytes = new TextEncoder().encode(code);
  const decoder = new TextDecoder();
  const long: string[] = [];
  for (const s of strings) {
    if (s.escaped) continue;
    let size = s.end - s.start;
    for (const [a, b] of s.keep) size -= b - a;
    if (size <= MAX_SAY_BYTES) continue;
    const start = [...decoder.decode(bytes.subarray(s.start, s.end))].slice(0, 20).join("");
    long.push(`${JSON.stringify(`${start}…`)}: ${size}`);
  }
  return long;
}

function rewriteSay(
  start: number,
  end: number,
  keep: [number, number][],
  text: (start: number, end: number) => string,
  problems: string[],
): string {
  const kept: string[] = [];
  let body = "";
  let at = start;
  for (const [a, b] of keep) {
    body += text(at, a) + KEPT;
    kept.push(text(a, b));
    at = b;
  }
  body += text(at, end);
  // KEPT in the source itself would put the #{...} back in the wrong places.
  if (body === "" || body.split(KEPT).length !== kept.length + 1) return text(start, end);

  // The text between the tags and the #{...}, alternating with what stays.
  const parts: string[] = [];
  body.split(/(<[^<>]*>)/).forEach((segment, i) => {
    if (i % 2 === 1) parts.push(segment);
    else segment.split(KEPT).forEach((t, j) => parts.push(...(j === 0 ? [t] : [KEPT, t])));
  });
  const last = parts.length - 1;
  const quoted = body.split(KEPT).reduce((s, t, i) => s + kept[i - 1] + t);
  const rewritten = parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      const edges = { start: i === 0, end: i === last };
      const kana = normalizeKana(part, edges);
      for (const problem of checkKana(kana, edges)) problems.push(`the say string ${JSON.stringify(quoted)}: ${problem}`);
      return kana;
    })
    .join("");
  let k = 0;
  return rewritten.replace(new RegExp(KEPT, "g"), () => kept[k++]);
}
