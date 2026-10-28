import { checkKana } from "./check";
import { normalizeKana } from "./normalize";

// say("...") or say('...') with a literal string and no escapes.
const SAY = /\bsay\(\s*(["'])((?:(?!\1)[^\\])*)\1/g;

// Rewrites the kana in the say calls of code with normalizeKana, and returns
// what still cannot be read. The device puts the strings together at run time
// (say("#{n}かい")), so the parts outside #{...} are fragments, and the device
// makes sure that the whole ends a sentence.
export function normalizeSays(code: string): { code: string; problems: string[] } {
  const problems: string[] = [];
  const rewritten = code.replace(SAY, (call, quote: string, text: string) => {
    // Single quotes do not interpolate.
    const parts = quote === '"' ? text.split(/(#\{[^}]*\})/) : [text];
    const kana = parts
      .map((part, i) => {
        if (i % 2 === 1) return part;
        const fixed = normalizeKana(part, { fragment: true });
        for (const problem of checkKana(fixed, { fragment: true })) problems.push(`say(${quote}${text}${quote}): ${problem}`);
        return fixed;
      })
      .join("");
    return call.replace(`${quote}${text}${quote}`, `${quote}${kana}${quote}`);
  });
  return { code: rewritten, problems };
}
