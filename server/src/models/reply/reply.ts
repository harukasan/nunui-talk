import { checkKana } from "../../aquestalk/check";
import { normalizeCodeKana } from "../../aquestalk/code";
import { normalizeKana } from "../../aquestalk/normalize";
import type { SkillArg } from "../skills/args";
import type { SkillCodingJobNotices, SkillCodingJobNotice } from "../skill-coding-job/notices";
import type { OpenSkillCodingJob } from "../skill-coding-job/job";
import type { Deps } from "../../deps";
import type { TalkResponse } from "../../schema";
import { callableName, type SkillRunner } from "../skills/calls";
import { CONFIRM_SECONDS, confirmCode, confirmDeleteCode, NO_SUCH_SKILL } from "../../views/confirm";
import type { SkillProposal } from "../skills/proposal";
import type { SkillProposals } from "../skills/proposal-store";
import type { SkillSummary } from "../skills/values";
import { type CheckedReply, checkedReply, type SkillChoice } from "./checked";
import type { ReplyOptions } from "../../clients/openai/generator";

// The reply as the routes get it. With `proposed`, the reply offered to make
// the skill of that name, and its code asks whether it may: the code carries the
// id of the proposal, which is kept out of the records (see context.ts).
// notices are the ids of the notices that the speech tells: whoever sends the
// reply marks them sent once it went out.
export type Reply = Omit<CheckedReply, "proposal" | "delete_skill"> & { proposed?: string; notices: string[] };

// What the code says when the nui is making another skill already.
export const SKILL_CODING_JOB_BUSY = "いまわ/ほかの/わざを/つくって/いるよ。";

// The speech when nothing was heard.
export const NOT_HEARD = "ごめんね、よく/きこえなかったよ。";

// The reply without asking the LLM, when nothing was heard.
export function notHeard(transcript: string): TalkResponse {
  return { transcript, speech: NOT_HEARD, skill: null, code: null, seconds: null, stop: false };
}

export type RespondOptions = Omit<ReplyOptions, "skills" | "skillRun" | "skillArgs" | "making" | "onSpeech"> & {
  // Gets the speech before the code is written, with the ids of the notices
  // that it tells, unless the chip cannot read it.
  onSpeech?: (speech: string, notices: string[]) => void;
  // The nui whose skills the reply may call. Without it, no skills.
  deviceId?: string | null;
  // Whether the nui keeps the skills and runs them with Skill.run (see
  // SKILL_RUN_API), so that the reply names the skills in place of their source.
  runsSkills?: boolean;
  // Whether it passes arguments to them too (see SKILL_ARGS_API).
  passesArgs?: boolean;
  // Gets the number of the version when a skill was read for the reply. The
  // reply may still come without the skill, if the chip cannot say it.
  onSkill?: (version: number) => void;
};

// The most bytes that the nui says at once (Voice::MAX_BYTES).
export const MAX_SPEECH_BYTES = 1023;

// The notices, oldest first, that fit before the speech: the others wait for
// a later reply.
export function fitting(notices: SkillCodingJobNotice[], speech: string): SkillCodingJobNotice[] {
  const encoder = new TextEncoder();
  let size = encoder.encode(speech).length;
  const fit: SkillCodingJobNotice[] = [];
  for (const notice of notices) {
    size += encoder.encode(notice.text).length;
    if (size > MAX_SPEECH_BYTES) break;
    fit.push(notice);
  }
  return fit;
}

export const textOf = (notices: SkillCodingJobNotice[]) => notices.map((n) => n.text).join("");

// The speech as the nui speaks it, or null when the chip cannot read it and
// the LLM has to write it again.
export function speakable(speech: string): string | null {
  const kana = normalizeKana(speech);
  return checkKana(kana).length === 0 ? kana : null;
}

// The nui's reply to what was heard, checked by checkedReply. onSpeech gets the
// speech before the code is written, rewritten as checkedReply will, unless
// the chip cannot read it and the LLM has to write it again. The notices of
// the nui's jobs come first in the speech; nothing here marks them sent.
export async function respond(
  transcript: string,
  deps: Pick<Deps, "generator" | "checkSyntax" | "skills" | "skillProposals" | "skillCodingJobNotices">,
  { deviceId, onSkill, runsSkills = false, passesArgs = false, onSpeech, ...options }: RespondOptions = {},
): Promise<Reply> {
  const [usable, notices, making] =
    deviceId === undefined
      ? [[], [], null]
      : await Promise.all([
          usableSkills(deps, deviceId),
          unreadNotices(deps.skillCodingJobNotices, deviceId),
          openJob(deps.skillCodingJobNotices, deviceId),
        ]);
  // A skill with arguments reads Skill.args, which a nui that passes none does
  // not have: that nui is as if it had no such skill.
  const runsHere = ({ args = [] }: { args?: SkillArg[] }) => passesArgs || args.length === 0;
  const skills = usable.filter(runsHere);
  const find = async (name: string) => {
    const found = await deps.skills.get(deviceId ?? null, name);
    return found && runsHere(found.version) ? found : null;
  };
  // The notices of the nui's jobs come first in the speech. The reply tells
  // no more of them than the speech sent before it.
  let toldEarly = notices;
  const early = onSpeech
    ? (speech: string) => {
        const kana = speakable(speech);
        if (kana === null) return;
        toldEarly = fitting(notices, kana);
        onSpeech(textOf(toldEarly) + kana, toldEarly.map((n) => n.id));
      }
    : undefined;
  const get = async (name: string) => {
    const found = await find(name);
    if (found) onSkill?.(found.version.number);
    return found;
  };
  // The skills that the code runs are looked up apart from get, which tells
  // the version of the skill that the reply chose.
  const runner: SkillRunner | undefined = runsSkills
    ? { find, compiled: (skill, source) => deps.skills.compiled(skill, source), passesArgs }
    : undefined;
  const choice: SkillChoice | undefined = skills.length === 0 ? undefined : { list: skills, get, runner };
  const { proposal, delete_skill, ...reply } = await checkedReply(
    transcript,
    deps.generator.reply(transcript, { ...options, onSpeech: early, skills, skillRun: runsSkills, skillArgs: runsSkills && passesArgs, making }),
    deps.generator,
    deps.checkSyntax,
    choice,
  );
  // Only a nui that can accept it gets the offer, whatever the LLM wrote.
  // So does only one that can delete a skill get the code that asks to.
  const result =
    proposal && options.proposes
      ? await offerSkill(reply, proposal, deps.skillProposals, deviceId)
      : delete_skill && options.deletes
        ? await askToDelete(reply, delete_skill, deps, deviceId)
        : reply;
  const told = fitting(toldEarly, result.speech);
  return { ...result, speech: textOf(told) + result.speech, notices: told.map((n) => n.id) };
}

// The notices that the reply tells, or none when they cannot be read: a reply
// does not fail for them.
async function unreadNotices(notices: SkillCodingJobNotices, deviceId: string | null): Promise<SkillCodingJobNotice[]> {
  try {
    return await notices.unread(deviceId);
  } catch (e) {
    console.warn({ noticesUnread: String(e) });
    return [];
  }
}

// The job that makes a skill for the nui now, or null, also when it cannot be
// read: a reply does not fail for it.
async function openJob(notices: SkillCodingJobNotices, deviceId: string | null): Promise<OpenSkillCodingJob | null> {
  try {
    return await notices.open(deviceId);
  } catch (e) {
    console.warn({ openJobUnread: String(e) });
    return null;
  }
}

// The reply that offers to make a skill, with the code that asks whether it
// may. A nui that is making another skill and a store that fails leave the
// speech alone, or say why.
async function offerSkill(
  reply: Omit<Reply, "notices">,
  proposal: SkillProposal,
  skillProposals: SkillProposals,
  deviceId: string | null | undefined,
): Promise<Omit<Reply, "notices">> {
  if (deviceId === undefined) {
    console.warn({ proposalDropped: proposal.name });
    return reply;
  }
  try {
    const proposed = await skillProposals.propose(deviceId, proposal);
    if ("busy" in proposed) return { ...reply, code: `say("${SKILL_CODING_JOB_BUSY}")`, seconds: CONFIRM_SECONDS };
    const { code, problems } = await normalizeCodeKana(confirmCode(proposed.name, proposed.id, proposed.remakes));
    if (problems.length > 0) {
      console.warn({ proposalDropped: proposed.name, problems });
      return reply;
    }
    return { ...reply, code, seconds: CONFIRM_SECONDS, proposed: proposed.name };
  } catch (e) {
    console.warn({ proposalFailed: String(e) });
    return reply;
  }
}

// The reply with the code that asks whether the nui may delete the skill, or
// that says that it has none of the name. A store that fails leaves the speech
// alone.
async function askToDelete(
  reply: Omit<Reply, "notices">,
  name: string,
  deps: Pick<Deps, "skills">,
  deviceId: string | null | undefined,
): Promise<Omit<Reply, "notices">> {
  if (deviceId === undefined) return reply;
  try {
    const found = callableName(name) ? await deps.skills.get(deviceId, name) : null;
    if (!found) console.warn({ unknownSkillToDelete: name });
    const { code, problems } = await normalizeCodeKana(found ? confirmDeleteCode(found.name) : `say("${NO_SUCH_SKILL}")`);
    if (problems.length > 0) {
      console.warn({ deletionDropped: name, problems });
      return reply;
    }
    return { ...reply, code, seconds: CONFIRM_SECONDS };
  } catch (e) {
    console.warn({ deletionFailed: String(e) });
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
