import { normalizeCodeKana } from "../aquestalk/code";
import type { SkillWithVersion } from "./store";

// How deep skills may call skills: a reply's code calling A, A calling B, and
// B calling C is three.
export const MAX_SKILL_DEPTH = 3;

// Skill.run("name") or Skill.run "name", with either quote.
const CALL = /\bSkill\.run(?:\s*\(\s*(["'])([^"'\n]+)\1\s*\)|[ \t]+(["'])([^"'\n]+)\3)/g;
// Any other use of Skill, which the nui does not have.
const OTHER = /\bSkill\b/;

export type ExpandedCode =
  | { ok: true; code: string; seconds: number; called: string[] }
  | { ok: false; error: string };

// The code with each Skill.run("name") replaced by a call of a method that
// holds the code of that skill, so that the nui runs it as plain code. The
// methods are defined before the code, one for each version, named after the
// version: a method has its own local variables, so that a skill cannot change
// those of the code that calls it, and the same name always holds the same
// code, as methods stay defined for other code on the nui. seconds is what the
// calls add, from the seconds saved with each skill. Skills that call
// themselves, or call deeper than MAX_SKILL_DEPTH, and names the nui does not
// have are errors for the LLM to fix, as is any other use of Skill.
// `within` names the skills that the code is already inside of.
export async function expandSkillCalls(
  code: string,
  get: ((name: string) => Promise<SkillWithVersion | null>) | undefined,
  within: string[] = [],
): Promise<ExpandedCode> {
  const methods = new Map<number, string>();
  const found = new Map<string, Expanded>();
  try {
    const top = await expand(code, within, get, methods, found);
    if (methods.size === 0) return { ok: true, code, seconds: 0, called: [] };
    return { ok: true, code: [...methods.values(), top.code].join(""), seconds: top.seconds, called: [...found.keys()] };
  } catch (e) {
    if (e instanceof SkillCallError) return { ok: false, error: e.message };
    throw e;
  }
}

class SkillCallError extends Error {}

interface Expanded {
  code: string;
  seconds: number;
  method?: string;
}

async function expand(
  code: string,
  within: string[],
  get: ((name: string) => Promise<SkillWithVersion | null>) | undefined,
  methods: Map<number, string>,
  found: Map<string, Expanded>,
): Promise<Expanded> {
  const calls = [...code.matchAll(CALL)];
  const rest = code.replace(CALL, "");
  if (OTHER.test(rest)) {
    throw new SkillCallError('Skill can only be used as Skill.run("name"), with the name of a skill written as it is.');
  }
  if (calls.length === 0) return { code, seconds: 0 };
  if (!get) throw new SkillCallError("This nui has no skills: write the code without Skill.run.");

  let seconds = 0;
  let out = "";
  let done = 0;
  for (const call of calls) {
    const name = call[2] ?? call[4];
    const skill = await called(name, within, get, methods, found);
    seconds += skill.seconds;
    out += code.slice(done, call.index) + skill.method;
    done = call.index + call[0].length;
  }
  return { code: out + code.slice(done), seconds };
}

async function called(
  name: string,
  within: string[],
  get: (name: string) => Promise<SkillWithVersion | null>,
  methods: Map<number, string>,
  found: Map<string, Expanded>,
): Promise<Expanded> {
  if (within.includes(name)) {
    throw new SkillCallError(`The skill "${name}" calls itself through ${[...within, name].join(" → ")}.`);
  }
  if (within.length >= MAX_SKILL_DEPTH) {
    throw new SkillCallError(`Skills call skills more than ${MAX_SKILL_DEPTH} deep: ${[...within, name].join(" → ")}.`);
  }
  const known = found.get(name);
  if (known) return known;

  const skill = await get(name);
  if (!skill) throw new SkillCallError(`Skill.run("${name}"): this nui has no skill of that name.`);
  // Versions saved before the dashboard did this may have say strings that
  // the chip cannot read.
  const { code: source, problems } = await normalizeCodeKana(skill.version.source);
  if (problems.length > 0) {
    throw new SkillCallError(`Skill.run("${name}"): the skill has say strings that the chip cannot read.`);
  }
  const inner = await expand(source, [...within, name], get, methods, found);
  const method = `__nui_skill_${skill.version.id}`;
  const body = inner.code.endsWith("\n") ? inner.code : `${inner.code}\n`;
  methods.set(skill.version.id, `def ${method}\n${body}end\n`);
  const expanded = { code: inner.code, seconds: skill.version.seconds + inner.seconds, method };
  found.set(name, expanded);
  return expanded;
}
