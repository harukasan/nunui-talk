import { checkKana } from "../aquestalk/check";
import { normalizeCodeKana } from "../aquestalk/code";
import { normalizeKana } from "../aquestalk/normalize";
import type { NuiReply } from "../schema";
import type { Generator } from "./generator";
import { forbiddenNames, forbiddenNamesError } from "./names";
import type { SyntaxChecker } from "./syntax";

const MAX_RETRIES = 2;

// The speech when the LLM could not write one the chip reads.
export const CANNOT_SAY = "ごめんね、うまく/いえなかった。";

// Makes the reply safe for the device, so that it never receives speech the
// chip cannot say or broken code. First the speech: it is rewritten for
// AquesTalk, and written again by the LLM while the chip still cannot read it.
// Then the code: its kana is rewritten the same way, and it is fixed until it
// compiles, uses only the names allowed on the device (names.ts), and its say
// strings can be read. A fix of the code keeps the speech
// checked before, which /v1/live may have sent already. What is still wrong
// after that is dropped.
export async function checkedReply(
  transcript: string,
  first: Promise<NuiReply>,
  generator: Generator,
  checkSyntax: SyntaxChecker,
): Promise<NuiReply> {
  let reply = await first;
  for (let attempt = 0; ; attempt++) {
    const speech = normalizeKana(reply.speech);
    // An empty speech is fine: the code may do all the talking.
    const unreadable = speech === "" ? [] : checkKana(speech);
    if (unreadable.length === 0) {
      reply = { ...reply, speech };
      break;
    }
    console.warn({ attempt, unreadable, speech });
    if (attempt === MAX_RETRIES) {
      reply = { ...reply, speech: CANNOT_SAY };
      break;
    }
    reply = await generator.fixSpeech({ transcript, speech, code: reply.code, error: unreadable.join("\n") });
  }

  const { speech } = reply;
  for (let attempt = 0; ; attempt++) {
    if (reply.code === null) return reply;
    const { code, problems } = await normalizeCodeKana(reply.code);
    const names = forbiddenNames(code);
    let error: string | null = null;
    if (problems.length > 0) {
      error = `The chip cannot read these say strings:\n${problems.join("\n")}`;
    } else if (names.length > 0) {
      error = forbiddenNamesError(names);
    } else {
      const result = await checkSyntax(code);
      if (!result.ok) error = result.error;
    }
    if (error === null) return { ...reply, code };
    console.warn({ attempt, codeError: error, code });
    if (attempt === MAX_RETRIES) return { ...reply, code: null, seconds: null };
    reply = { ...(await generator.fix({ transcript, code, error })), speech };
  }
}
