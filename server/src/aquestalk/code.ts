import { checkKana } from "./check";
import { fixKana, normalizeKana } from "./normalize";
import { findStrings } from "./strings";

// Kana or half-width katakana, to tell strings that may be spoken.
const KANA = /[\u3040-\u30ff\uff65-\uff9f]/;

// Stands for a #{...} while a say string is split at its tags.
const KEPT = String.fromCodePoint(0xe000);

// Rewrites the kana in the string literals of code for AquesTalk, finding them
// with Prism. A string given to say is normalized like the speech, and what
// still cannot be read is returned. A part of it next to #{...} is put
// together at run time, so only the start and the end of the whole string
// follow the rules for them, and a tag keeps the #{...} inside it
// (<NUMK VAL=#{n}>). Other strings with kana, such as hands = ["グー", ...],
// may reach say later, so their kana is fixed, but they are not checked.
// Strings with escapes, and code that does not parse, are left alone.
export async function normalizeCodeKana(code: string): Promise<{ code: string; problems: string[] }> {
  const strings = await findStrings(code);
  if (strings === null) return { code, problems: [] };
  const bytes = new TextEncoder().encode(code);
  const decoder = new TextDecoder();
  const text = (start: number, end: number) => decoder.decode(bytes.subarray(start, end));
  const problems: string[] = [];
  let out = "";
  let done = 0;
  for (const s of strings.sort((a, b) => a.start - b.start)) {
    // A string inside the #{...} of a say string stays with it.
    if (s.start < done || s.escaped) continue;
    let rewritten: string;
    if (s.say) {
      rewritten = rewriteSay(s.start, s.end, s.keep, text, problems);
    } else {
      const body = text(s.start, s.end);
      if (!KANA.test(body)) continue;
      rewritten = fixKana(body);
    }
    out += text(done, s.start) + rewritten;
    done = s.end;
  }
  return { code: out + text(done, bytes.length), problems };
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
