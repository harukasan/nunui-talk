import { checkKana } from "../aquestalk/check";
import { normalizeSays } from "../aquestalk/code";
import { normalizeKana } from "../aquestalk/normalize";
import type { NuiReply } from "../schema";
import type { Generator } from "./generator";
import type { SyntaxChecker } from "./syntax";

const MAX_RETRIES = 2;

// The speech when the LLM could not write one the chip reads.
export const CANNOT_SAY = "ごめんね、うまく/いえなかった。";

// Makes the reply safe for the device. The speech is rewritten for AquesTalk,
// and the LLM writes it again while it still has characters the chip cannot
// read. The code is asked to be fixed until it compiles and its say strings
// can be read. What is still wrong after that is dropped, so that the device
// never receives broken code or speech it cannot say.
export async function checkedReply(
  transcript: string,
  first: Promise<NuiReply>,
  generator: Generator,
  checkSyntax: SyntaxChecker,
): Promise<NuiReply> {
  let reply = await first;
  let speechFixes = 0;
  let codeFixes = 0;
  for (;;) {
    const speech = normalizeKana(reply.speech);
    const unreadable = checkKana(speech);
    if (unreadable.length > 0) {
      console.warn({ attempt: speechFixes, unreadable, speech });
      if (speechFixes < MAX_RETRIES) {
        speechFixes += 1;
        reply = await generator.fixSpeech({ transcript, speech, code: reply.code, error: unreadable.join("\n") });
        continue;
      }
    }
    reply = { ...reply, speech: unreadable.length > 0 ? CANNOT_SAY : speech };
    if (reply.code === null) return reply;

    const says = normalizeSays(reply.code);
    const code = says.code;
    let error: string | null = null;
    if (says.problems.length > 0) {
      error = `The chip cannot read these say strings:\n${says.problems.join("\n")}`;
    } else {
      const result = await checkSyntax(code);
      if (!result.ok) error = result.error;
    }
    if (error === null) return { ...reply, code };
    console.warn({ attempt: codeFixes, codeError: error, code });
    if (codeFixes === MAX_RETRIES) return { ...reply, code: null, seconds: null };
    codeFixes += 1;
    reply = await generator.fix({ transcript, code, error });
  }
}
