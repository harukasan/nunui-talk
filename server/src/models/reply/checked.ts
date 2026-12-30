import { checkKana } from "../../aquestalk/check";
import { normalizeCodeKana } from "../../aquestalk/code";
import { normalizeKana } from "../../aquestalk/normalize";
import type { GeneratedReply } from "../../schema";
import { skillArgValues } from "../skills/args";
import { type GoneSkill, type SkillRef, type SkillRunner, callableName, SkillCallError, skillCalls, skillRunCode, skillsRunBy } from "../skills/calls";
import { usesAnswerQuestion } from "../skill-coding-job/questions";
import { usesAcceptProposal, usesSkillDelete } from "../../views/confirm";
import { SkillProposal, type SkillProposalInput } from "../skills/proposal";
import type { SkillSummary, SkillWithVersion } from "../skills/values";
import type { Generator } from "../../clients/openai/generator";
import type { SyntaxChecker } from "../../picoruby/syntax";

const MAX_RETRIES = 2;

// The speech when the LLM could not write one the chip reads.
export const CANNOT_SAY = "ごめんね、うまく/いえなかった。";

// The skills that the LLM was shown, and how to get one of them.
export interface SkillChoice {
  list: SkillSummary[];
  // The skill that the reply chose.
  get(name: string): Promise<SkillWithVersion | null>;
  // For a nui that keeps the skills and runs them with Skill.run: the skills
  // that the code runs. Without it, the reply sends the source of the skill.
  runner?: SkillRunner;
}

// The reply, with the skills that its code runs on a nui that keeps them, or
// the skill that it offers to make in place of a code, checked.
export type CheckedReply = Omit<GeneratedReply, "proposal" | "skill_args"> & { proposal?: SkillProposal | null; skills?: (SkillRef | GoneSkill)[] };

// Makes the reply safe for the device, so that it never receives speech the
// chip cannot say or broken code. First the speech: it is rewritten for
// AquesTalk, and written again by the LLM while the chip still cannot read it.
// Then the code: its kana is rewritten the same way, and it is fixed until it
// compiles and its say strings can be read. A fix of the code keeps the speech
// checked before, which may have gone out already. What is still wrong
// after that is dropped.
// A reply that calls a skill gets the code of the skill, whose syntax was
// checked when it was saved; its say strings are rewritten for the chip here
// too, as a version may have been saved before that was done. A skill that
// the nui does not have is asked for again once, and then dropped, as is one
// that cannot be read or said. A nui that keeps the skills gets
// Skill.run("名前") in place of the source, and the skills that the code runs,
// for it to fetch those it does not have. A code that the LLM wrote may run
// skills with Skill.run too, on such a nui and with names it has.
// A reply that offers to make a skill (proposal) keeps its speech and has no code
// or skill: the server writes the code that asks (see views/confirm.ts). Its
// proposal is written again until SkillProposal.create takes it, or dropped.
// So does a reply that deletes a skill (delete_skill).
export async function checkedReply(
  transcript: string,
  first: Promise<GeneratedReply>,
  generator: Generator,
  checkSyntax: SyntaxChecker,
  skills?: SkillChoice,
  // As in ReplyOptions, for a speech that is written again.
  fromOwner?: boolean,
): Promise<CheckedReply> {
  let reply: GeneratedReply = await first;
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
    // Only the speech is written again: the skill that the reply called with
    // its arguments, or the one it offers to make or deletes, stays.
    const { skill, skill_args, proposal, delete_skill } = reply;
    reply = { ...(await generator.fixSpeech({ transcript, speech, code: reply.code, error: unreadable.join("\n"), fromOwner })), skill, skill_args, proposal, delete_skill };
  }

  const { skill_args, ...checked } = reply;
  if (reply.proposal) {
    return { ...checked, proposal: await checkedProposal(transcript, reply.speech, reply.proposal, generator), skill: null, code: null, seconds: null, delete_skill: null };
  }
  if (reply.delete_skill) return { ...checked, proposal: null, skill: null, code: null, seconds: null };
  return checkedCode(transcript, await withSkill(transcript, { ...checked, proposal: null }, skill_args ?? [], generator, skills), generator, checkSyntax, skills);
}

// The proposal as the server keeps it, written again while it cannot be one;
// null when it still cannot. Only the proposal is written again: the speech
// stays, as it may have gone out already.
async function checkedProposal(
  transcript: string,
  speech: string,
  first: SkillProposalInput,
  generator: Generator,
): Promise<SkillProposal | null> {
  let proposal: SkillProposalInput | null | undefined = first;
  for (let attempt = 0; proposal; attempt++) {
    const checked = SkillProposal.create(proposal);
    if (!("problems" in checked)) return checked;
    console.warn({ attempt, proposalProblems: checked.problems, proposal: proposal.name });
    if (attempt === MAX_RETRIES) break;
    proposal = (await generator.fixProposal({ transcript, speech, proposal, problems: checked.problems })).proposal;
  }
  return null;
}

// The code of the reply, fixed until it compiles and the chip reads its say
// strings, or dropped.
async function checkedCode(
  transcript: string,
  first: CheckedReply,
  generator: Generator,
  checkSyntax: SyntaxChecker,
  skills: SkillChoice | undefined,
): Promise<CheckedReply> {
  let reply = first;
  if (reply.skill !== null) return reply;

  const { speech } = reply;
  for (let attempt = 0; ; attempt++) {
    if (reply.code === null) return reply;
    const { code, problems } = await normalizeCodeKana(reply.code);
    let error: string | null = null;
    if (usesAcceptProposal(code)) {
      // Only the code of the server starts making a skill.
      error = "The code may not call Skill.accept_proposal: offer to make a skill with proposal instead.";
    } else if (usesAnswerQuestion(code)) {
      error = "The code may not call Skill.answer_question.";
    } else if (usesSkillDelete(code)) {
      // Only the code of the server deletes a skill, after it asked.
      error = "The code may not call Skill.delete.";
    } else if (problems.length > 0) {
      error = `The chip cannot read these say strings:\n${problems.join("\n")}`;
    } else {
      const result = await checkSyntax(code);
      if (!result.ok) error = result.error;
    }
    if (error === null) {
      try {
        const run = await skillsOfCode(code, skills);
        return run.length === 0 ? { ...reply, code } : { ...reply, code, skills: run };
      } catch (e) {
        if (!(e instanceof SkillCallError)) {
          // The nui still says the speech.
          console.warn({ skillsFailed: String(e), code });
          return { ...reply, code: null, seconds: null };
        }
        error = e.message;
      }
    }
    console.warn({ attempt, codeError: error, code });
    if (attempt === MAX_RETRIES) return { ...reply, code: null, seconds: null };
    reply = { ...(await generator.fix({ transcript, code, error })), speech, skill: null, proposal: null };
  }
}

// The reply with the code of the skill it calls, with the arguments that the
// LLM gave it, or without the skill. The speech stays as it was checked. A
// store that fails drops the skill, so that the nui still replies.
async function withSkill(
  transcript: string,
  reply: CheckedReply,
  args: NonNullable<GeneratedReply["skill_args"]>,
  generator: Generator,
  skills: SkillChoice | undefined,
): Promise<CheckedReply> {
  const { speech } = reply;
  for (let attempt = 0; ; attempt++) {
    if (reply.skill === null) return reply;
    let found: SkillWithVersion | null = null;
    try {
      found = skills ? await skills.get(reply.skill) : null;
    } catch (e) {
      console.warn({ skill: reply.skill, skillFailed: String(e) });
      return { ...reply, skill: null };
    }
    if (found) {
      const { code, problems } = await normalizeCodeKana(found.version.source);
      if (problems.length > 0) {
        console.warn({ skill: found.name, unreadableSkill: problems });
        return { ...reply, skill: null };
      }
      const { seconds } = found.version;
      if (skills?.runner) {
        // A skill saved with a name that Skill.run cannot call goes as its
        // source, with the skills that it runs.
        const callable = callableName(found.name);
        const values = skillArgValues(found.version.args, args);
        const run = callable ? skillRunCode(found.name, values) : code;
        try {
          const refs = await skillsRunBy(run, skills.runner, callable ? [found] : []);
          return { ...reply, skill: found.name, code: run, seconds, skills: refs };
        } catch (e) {
          console.warn({ skill: found.name, skillFailed: String(e) });
          return { ...reply, skill: null };
        }
      }
      // This nui has no Skill.run, so a skill that runs others cannot run on it.
      const calls = skillCalls(code);
      if (calls.coded.length > 0 || calls.other) {
        console.warn({ skill: found.name, runsSkills: calls.coded });
        return { ...reply, skill: null };
      }
      return { ...reply, skill: found.name, code, seconds };
    }
    console.warn({ attempt, unknownSkill: reply.skill });
    if (!skills || attempt === 1) return { ...reply, skill: null };
    const { skill_args, ...again } = await generator.fixSkill({ transcript, speech, skill: reply.skill }, skills.list, skills.runner !== undefined);
    args = skill_args ?? [];
    reply = { ...again, speech, proposal: null };
  }
}

// The skills that a code the LLM wrote runs with Skill.run. On a nui that
// cannot run them, or has none, a code that uses Skill is to be written again.
async function skillsOfCode(code: string, skills: SkillChoice | undefined): Promise<(SkillRef | GoneSkill)[]> {
  const { names, coded, other } = skillCalls(code);
  if (names.length === 0 && !other) return [];
  if (!skills?.runner) {
    if (coded.length > 0 || other) throw new SkillCallError("This nui has no skills that a code can run: write the code without Skill.");
    return [];
  }
  try {
    return await skillsRunBy(code, skills.runner);
  } catch (e) {
    if (e instanceof SkillCallError) {
      throw new SkillCallError(`${e.message} The skills of this nui are: ${skills.list.map((s) => s.name).join(", ")}.`);
    }
    throw e;
  }
}
