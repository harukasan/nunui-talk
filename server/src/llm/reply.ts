import { checkKana } from "../aquestalk/check";
import { normalizeKana } from "../aquestalk/normalize";
import type { Deps } from "../deps";
import type { NuiReply, TalkResponse } from "../schema";
import type { SkillSummary } from "../skills/store";
import { checkedReply, type SkillChoice } from "./checked";
import type { ReplyOptions } from "./generator";

// The speech when nothing was heard.
export const NOT_HEARD = "ごめんね、よく/きこえなかったよ。";

// The reply without asking the LLM, when nothing was heard.
export function notHeard(transcript: string): TalkResponse {
  return { transcript, speech: NOT_HEARD, skill: null, code: null, seconds: null, stop: false };
}

export type RespondOptions = Omit<ReplyOptions, "skills"> & {
  // The nui whose skills the reply may call. Without it, no skills.
  deviceId?: string | null;
  // Gets the number of the version when a skill was read for the reply. The
  // reply may still come without the skill, if the chip cannot say it.
  onSkill?: (version: number) => void;
};

// The nui's reply to what was heard, checked by checkedReply. onSpeech gets the
// speech before the code is written, rewritten as checkedReply will, unless
// the chip cannot read it and the LLM has to write it again.
export async function respond(
  transcript: string,
  deps: Pick<Deps, "generator" | "checkSyntax" | "skills">,
  { deviceId, onSkill, ...options }: RespondOptions = {},
): Promise<NuiReply> {
  const { onSpeech } = options;
  const early = onSpeech
    ? (speech: string) => {
        const kana = normalizeKana(speech);
        if (checkKana(kana).length === 0) onSpeech(kana);
      }
    : undefined;
  const skills = deviceId === undefined ? [] : await usableSkills(deps, deviceId);
  const get = async (name: string) => {
    const found = await deps.skills.get(deviceId ?? null, name);
    if (found) onSkill?.(found.version.number);
    return found;
  };
  const choice: SkillChoice | undefined = skills.length === 0 ? undefined : { list: skills, get };
  return checkedReply(
    transcript,
    deps.generator.reply(transcript, { ...options, onSpeech: early, skills }),
    deps.generator,
    deps.checkSyntax,
    choice,
  );
}

// The skills of the nui, or none when the store cannot be read: the nui
// still replies.
async function usableSkills(deps: Pick<Deps, "skills">, deviceId: string | null): Promise<SkillSummary[]> {
  try {
    return await deps.skills.usable(deviceId);
  } catch (e) {
    console.warn({ skillsFailed: String(e) });
    return [];
  }
}
