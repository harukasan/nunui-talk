import { checkKana } from "../aquestalk/check";
import { normalizeCodeKana } from "../aquestalk/code";
import { normalizeKana } from "../aquestalk/normalize";
import type { Deps } from "../deps";
import type { TalkResponse } from "../schema";
import type { SkillRunner } from "../skills/calls";
import { type ProposedSkill, type SkillProposals, CONFIRM_SECONDS, confirmCode, skillNameOf } from "../skills/proposals";
import type { SkillSummary } from "../skills/store";
import { type CheckedReply, checkedReply, type SkillChoice } from "./checked";
import type { ReplyOptions } from "./generator";

// The reply as the routes get it. With `proposed`, the reply offered to make
// the skill of that name, and its code asks whether it may: the code carries the
// id of the proposal, which is kept out of the records (see context.ts).
export type Reply = Omit<CheckedReply, "proposal"> & { proposed?: string };

// What the code says when the nui is making another skill already.
export const BUSY_CODING = "いまわ/ほかの/わざを/つくって/いるよ。";

// The speech when nothing was heard.
export const NOT_HEARD = "ごめんね、よく/きこえなかったよ。";

// The reply without asking the LLM, when nothing was heard.
export function notHeard(transcript: string): TalkResponse {
  return { transcript, speech: NOT_HEARD, skill: null, code: null, seconds: null, stop: false };
}

export type RespondOptions = Omit<ReplyOptions, "skills" | "skillRun"> & {
  // The nui whose skills the reply may call. Without it, no skills.
  deviceId?: string | null;
  // Whether the nui keeps the skills and runs them with Skill.run (see
  // SKILL_RUN_API), so that the reply names the skills in place of their source.
  runsSkills?: boolean;
  // Gets the number of the version when a skill was read for the reply. The
  // reply may still come without the skill, if the chip cannot say it.
  onSkill?: (version: number) => void;
};

// The nui's reply to what was heard, checked by checkedReply. onSpeech gets the
// speech before the code is written, rewritten as checkedReply will, unless
// the chip cannot read it and the LLM has to write it again.
export async function respond(
  transcript: string,
  deps: Pick<Deps, "generator" | "checkSyntax" | "skills" | "skillProposals">,
  { deviceId, onSkill, runsSkills = false, ...options }: RespondOptions = {},
): Promise<Reply> {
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
  // The skills that the code runs are looked up apart from get, which tells
  // the version of the skill that the reply chose.
  const runner: SkillRunner | undefined = runsSkills
    ? { find: (name) => deps.skills.get(deviceId ?? null, name), compiled: (skill, source) => deps.skills.compiled(skill, source) }
    : undefined;
  const choice: SkillChoice | undefined = skills.length === 0 ? undefined : { list: skills, get, runner };
  const { proposal, ...reply } = await checkedReply(
    transcript,
    deps.generator.reply(transcript, { ...options, onSpeech: early, skills, skillRun: runsSkills }),
    deps.generator,
    deps.checkSyntax,
    choice,
  );
  // Only a nui that can accept it gets the offer, whatever the LLM wrote.
  return proposal && options.proposes ? offerSkill(reply, proposal, deps.skillProposals, deviceId) : reply;
}

// The reply that offers to make a skill, with the code that asks whether it
// may. A name that cannot be a skill's, a nui that is making another skill,
// and a store that fails leave the speech alone, or say why.
async function offerSkill(
  reply: Omit<CheckedReply, "proposal">,
  proposal: ProposedSkill,
  skillProposals: SkillProposals,
  deviceId: string | null | undefined,
): Promise<Reply> {
  const name = skillNameOf(proposal.name);
  if (name === null || deviceId === undefined) {
    console.warn({ proposalDropped: proposal.name });
    return reply;
  }
  try {
    const proposed = await skillProposals.propose(deviceId, { ...proposal, name });
    if ("busy" in proposed) return { ...reply, code: `say("${BUSY_CODING}")`, seconds: CONFIRM_SECONDS };
    const { code, problems } = await normalizeCodeKana(confirmCode(name, proposed.id));
    if (problems.length > 0) {
      console.warn({ proposalDropped: name, problems });
      return reply;
    }
    return { ...reply, code, seconds: CONFIRM_SECONDS, proposed: name };
  } catch (e) {
    console.warn({ proposalFailed: String(e) });
    return reply;
  }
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
