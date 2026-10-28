import type { Generator } from "./generator";
import type { NuiReply } from "../schema";
import type { SyntaxChecker } from "./syntax";

const MAX_RETRIES = 2;

// Asks the LLM to fix the code until it compiles. If it still does not compile,
// returns only the speech so the device never receives broken code.
export async function checkedReply(
  transcript: string,
  first: Promise<NuiReply>,
  generator: Generator,
  checkSyntax: SyntaxChecker,
): Promise<NuiReply> {
  let reply = await first;
  for (let attempt = 0; ; attempt++) {
    if (reply.code === null) return reply;
    const result = await checkSyntax(reply.code);
    if (result.ok) return reply;
    console.warn({ attempt, syntaxError: result.error, code: reply.code });
    if (attempt === MAX_RETRIES) return { ...reply, code: null, seconds: null };
    reply = await generator.fix({ transcript, code: reply.code, error: result.error });
  }
}
