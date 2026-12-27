import { checkKana } from "../aquestalk/check";
import { normalizeCodeKana } from "../aquestalk/code";
import { normalizeKana } from "../aquestalk/normalize";
import type { NuiReply } from "../schema";
import { expandSkillCalls } from "../skills/calls";
import type { SkillSummary, SkillWithVersion } from "../skills/store";
import type { Generator } from "./generator";
import type { SyntaxChecker } from "./syntax";

const MAX_RETRIES = 2;

// The speech when the LLM could not write one the chip reads.
export const CANNOT_SAY = "ごめんね、うまく/いえなかった。";

// The skills that the LLM was shown, and how to get one of them.
export interface SkillChoice {
  list: SkillSummary[];
  get(name: string): Promise<SkillWithVersion | null>;
}

// Makes the reply safe for the device, so that it never receives speech the
// chip cannot say or broken code. First the speech: it is rewritten for
// AquesTalk, and written again by the LLM while the chip still cannot read it.
// Then the code: its kana is rewritten the same way, and it is fixed until it
// compiles and its say strings can be read. A fix of the code keeps the speech
// checked before, which /v1/live may have sent already. What is still wrong
// after that is dropped.
// A reply that calls a skill gets the code of the skill, whose syntax was
// checked when it was saved; its say strings are rewritten for the chip here
// too, as a version may have been saved before that was done. A skill that
// the nui does not have is asked for again once, and then dropped, as is one
// that cannot be read or said.
// Code may also run skills with Skill.run("name"): once the code compiles,
// each call is replaced by the code of the skill (see expandSkillCalls), and
// a call that cannot be is an error that the LLM fixes like the others. The
// seconds of the skills are added to the reply's.
export async function checkedReply(
  transcript: string,
  first: Promise<NuiReply>,
  generator: Generator,
  checkSyntax: SyntaxChecker,
  skills?: SkillChoice,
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
    // Only the speech is written again: the skill that the reply called stays.
    const { skill } = reply;
    reply = { ...(await generator.fixSpeech({ transcript, speech, code: reply.code, error: unreadable.join("\n") })), skill };
  }

  reply = await withSkill(transcript, reply, generator, skills);
  if (reply.skill !== null) return reply;

  const { speech } = reply;
  for (let attempt = 0; ; attempt++) {
    if (reply.code === null) return reply;
    const { code, problems } = await normalizeCodeKana(reply.code);
    let error: string | null = null;
    if (problems.length > 0) {
      error = `The chip cannot read these say strings:\n${problems.join("\n")}`;
    } else {
      const result = await checkSyntax(code);
      if (!result.ok) error = result.error;
    }
    if (error === null) {
      const expanded = await expandSkillCalls(code, skills?.get);
      if (expanded.ok && expanded.called.length === 0) return { ...reply, code };
      if (expanded.ok) {
        // The skills compiled when they were saved; this checks them together.
        const result = await checkSyntax(expanded.code);
        if (result.ok) return { ...reply, code: expanded.code, seconds: (reply.seconds ?? 0) + expanded.seconds };
        error = result.error;
      } else {
        error = expanded.error;
      }
    }
    console.warn({ attempt, codeError: error, code });
    if (attempt === MAX_RETRIES) return { ...reply, code: null, seconds: null };
    const req = { transcript, code, error };
    reply = { ...(await (skills ? generator.fix(req, skills.list) : generator.fix(req))), speech, skill: null };
  }
}

// The reply with the code of the skill it calls, or without the skill. The
// speech stays as it was checked. A store that fails drops the skill, so that
// the nui still replies.
async function withSkill(
  transcript: string,
  reply: NuiReply,
  generator: Generator,
  skills: SkillChoice | undefined,
): Promise<NuiReply> {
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
      // A skill may run other skills.
      const expanded = await expandSkillCalls(code, skills?.get, [found.name]);
      if (!expanded.ok) {
        console.warn({ skill: found.name, skillCallFailed: expanded.error });
        return { ...reply, skill: null };
      }
      return { ...reply, skill: found.name, code: expanded.code, seconds: found.version.seconds + expanded.seconds };
    }
    console.warn({ attempt, unknownSkill: reply.skill });
    if (!skills || attempt === 1) return { ...reply, skill: null };
    reply = { ...(await generator.fixSkill({ transcript, speech, skill: reply.skill }, skills.list)), speech };
  }
}
