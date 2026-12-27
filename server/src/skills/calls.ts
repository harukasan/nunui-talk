import { normalizeCodeKana } from "../aquestalk/code";
import type { SkillWithVersion } from "./store";

// The number of the device API (`api` in the params of talk and think) from
// which a nui keeps the skills it runs and runs them with Skill.run("名前"),
// fetching those it does not have with code.get. A nui that sends no `api` is 1.
export const SKILL_RUN_API = 2;

// How deep the skills that a skill runs are followed. The nui can still run a
// skill deeper than that, if it has it already.
export const MAX_SKILL_DEPTH = 3;

// A skill that the code of a reply runs, as the reply tells the nui: the nui
// fetches the code by its id with code.get unless it has it.
export interface SkillRef {
  name: string;
  // The id of the compiled code.
  id: string;
  seconds: number;
  // The size of the compiled code.
  bytes: number;
}

// The skills of the nui, for the skills that a reply runs.
export interface SkillRunner {
  // A skill that the nui can run, or null. Throws when the store cannot be read.
  find(name: string): Promise<SkillWithVersion | null>;
  // The compiled code of the skill's version, from its source as the nui gets it.
  compiled(skill: SkillWithVersion, source: string): Promise<{ id: string; bytes: number }>;
}

// A call of a skill in the code that the LLM has to write again.
export class SkillCallError extends Error {}

// Without parentheses, the string must be the whole argument: what follows it
// ends the call (a line end, `;`, `#`, `}`, or a modifier such as `if`), so
// that `Skill.run "ひかる" + "うた"` is not read as a call of 「ひかる」.
const CALL =
  /\bSkill\.run(?:\s*\(\s*(["'])([^"'\\#\n]+)\1\s*\)|[ \t]+(["'])([^"'\\#\n]+)\3(?=[ \t]*(?:[\r\n;#}]|$|(?:if|unless|while|until|rescue|and|or|end)\b)))/g;

// The names of the skills that the code runs with Skill.run("名前"), and
// whether it uses Skill in another way, whose skill the server cannot tell.
export function skillCalls(code: string): { names: string[]; other: boolean } {
  const calls = [...code.matchAll(CALL)].map((m) => m[2] ?? m[4]);
  // Without the calls read, so that a skill named like "Skill" is not a use.
  const other = /\bSkill\b/.test(code.replace(CALL, ""));
  return { names: [...new Set(calls)], other };
}

// The code that runs the skill, which the reply sends in place of its source.
// Skill names have no quotes, backslashes or #, so the name goes in as it is.
export function skillRunCode(name: string): string {
  return `Skill.run("${name}")`;
}

// The skills that the code runs, and the skills that those run, down to
// MAX_SKILL_DEPTH. A skill that the code itself calls and the nui does not
// have is a SkillCallError; one that a skill calls is left out, as Skill.run
// on the nui tells that it is missing. Each skill is in the list once.
export async function skillsRunBy(code: string, runner: SkillRunner, known: SkillWithVersion[] = []): Promise<SkillRef[]> {
  const { names, other } = skillCalls(code);
  if (other) {
    throw new SkillCallError('Skill can only be used as Skill.run("名前"), with the name of one of the skills written as a string.');
  }
  const refs: SkillRef[] = [];
  const seen = new Set<string>();
  let level = names;
  for (let depth = 1; depth <= MAX_SKILL_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const name of level) {
      if (seen.has(name)) continue;
      seen.add(name);
      const skill = known.find((s) => s.name === name) ?? (await runner.find(name));
      if (!skill) {
        if (depth === 1) throw new SkillCallError(`Skill.run("${name}"): this nui has no skill of that name.`);
        console.warn({ skill: name, missingInSkill: true });
        continue;
      }
      // As the reply sends the source of a skill to a nui that does not keep them.
      const { code: source, problems } = await normalizeCodeKana(skill.version.source);
      if (problems.length > 0) {
        if (depth === 1) throw new SkillCallError(`Skill.run("${name}"): the chip cannot say that skill, so do not run it.`);
        console.warn({ skill: name, unreadableSkill: problems });
        continue;
      }
      const { id, bytes } = await runner.compiled(skill, source);
      refs.push({ name: skill.name, id, seconds: skill.version.seconds, bytes });
      next.push(...skillCalls(source).names);
    }
    level = next;
  }
  return refs;
}
