import { type Token, tokenize } from "./tokenize";

export interface CheckOptions {
  // A part of a string that code puts together on the device, which need not
  // start or end a sentence.
  fragment?: boolean;
}

// What would make AquesTalk Ver.1 refuse the kana, by the format (§3.7) and
// the limits on the order of the symbols (§3.8). Empty if it reads them all.
export function checkKana(text: string, { fragment = false }: CheckOptions = {}): string[] {
  const tokens = tokenize(text);
  const problems: string[] = [];
  const at = (t: Token, what: string) => problems.push(`${what} "${t.text}" at ${t.at}`);
  let accented = false;
  tokens.forEach((t, i) => {
    const prev: Token | undefined = tokens[i - 1];
    switch (t.kind) {
      case "unknown":
        at(t, t.text.startsWith("<") ? "a tag it does not know" : "a character it cannot read");
        break;
      case "delimiter":
        if (!prev && !fragment) at(t, "a delimiter at the start");
        if (prev?.kind === "delimiter") at(t, "a second delimiter");
        if (prev?.text === "っ") at(t, "a delimiter after っ");
        accented = false;
        break;
      case "accent":
        if (prev?.kind !== "syllable") at(t, "an accent mark not after a syllable");
        if (accented) at(t, "a second accent mark in a phrase");
        accented = true;
        break;
      case "syllable":
        if (t.text === "ー" && (prev?.kind === "delimiter" || (!prev && !fragment))) at(t, "ー at the start of a phrase");
        if ((t.text === "ー" || t.text === "っ") && prev?.text === "っ") at(t, `${t.text} after っ`);
        break;
    }
  });
  const last = tokens.at(-1);
  if (!fragment && last?.kind !== "delimiter") problems.push("no delimiter at the end");
  if (last?.text === "っ" && !fragment) problems.push("っ at the end");
  return problems;
}
