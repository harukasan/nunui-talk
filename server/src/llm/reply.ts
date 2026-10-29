import { checkKana } from "../aquestalk/check";
import { normalizeKana } from "../aquestalk/normalize";
import type { Deps } from "../deps";
import type { NuiReply, TalkResponse } from "../schema";
import { checkedReply } from "./checked";
import type { ReplyOptions } from "./generator";

// The speech when nothing was heard.
export const NOT_HEARD = "ごめんね、よく/きこえなかったよ。";

// The reply without asking the LLM, when nothing was heard.
export function notHeard(transcript: string): TalkResponse {
  return { transcript, speech: NOT_HEARD, code: null, seconds: null, stop: false };
}

// The nui's reply to what was heard, checked by checkedReply. onSpeech gets the
// speech before the code is written, rewritten as checkedReply will, unless
// the chip cannot read it and the LLM has to write it again.
export function respond(
  transcript: string,
  deps: Pick<Deps, "generator" | "checkSyntax">,
  options: ReplyOptions = {},
): Promise<NuiReply> {
  const { onSpeech } = options;
  const early = onSpeech
    ? (speech: string) => {
        const kana = normalizeKana(speech);
        if (checkKana(kana).length === 0) onSpeech(kana);
      }
    : undefined;
  return checkedReply(transcript, deps.generator.reply(transcript, { ...options, onSpeech: early }), deps.generator, deps.checkSyntax);
}
