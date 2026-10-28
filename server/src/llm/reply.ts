import type { Deps } from "../deps";
import type { NuiReply, TalkResponse } from "../schema";
import { checkedReply } from "./checked";

// The speech when nothing was heard.
export const NOT_HEARD = "ごめんね、よく/きこえなかったよ。";

// The reply without asking the LLM, when nothing was heard.
export function notHeard(transcript: string): TalkResponse {
  return { transcript, speech: NOT_HEARD, code: null, seconds: null, stop: false };
}

// The nui's reply to what was heard, with code that compiles. onSpeech gets the
// speech before the code is written.
export function respond(
  transcript: string,
  deps: Pick<Deps, "generator" | "checkSyntax">,
  onSpeech?: (speech: string) => void,
): Promise<NuiReply> {
  return checkedReply(transcript, deps.generator.reply(transcript, onSpeech), deps.generator, deps.checkSyntax);
}
