import { normalizeCodeKana } from "../../aquestalk/code";
import { rubyArgs, type SkillArgValues } from "./args";
import type { SkillWithVersion } from "./values";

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

// A skill that the code runs and the nui may no longer run, as it was deleted
// or stopped: the nui forgets the name, whose code it may still keep.
export interface GoneSkill {
  name: string;
  id: null;
}

// The skills of the nui, for the skills that a reply runs.
export interface SkillRunner {
  // A skill that the nui can run, or null. Throws when the store cannot be read.
  find(name: string): Promise<SkillWithVersion | null>;
  // The compiled code of the skill's version, from its source as the nui gets it.
  compiled(skill: SkillWithVersion, source: string): Promise<{ id: string; bytes: number }>;
  // Whether the nui passes arguments to a skill (SKILL_ARGS_API).
  passesArgs?: boolean;
}

// A call of a skill in the code that the LLM has to write again.
export class SkillCallError extends Error {}

// The name must be the whole first argument: a comma or the end of the call
// follows it. Without parentheses, a line end, `;`, `#`, `}`, or a modifier
// such as `if` ends the call, so that `Skill.run "ひかる" + "うた"` is not read
// as a call of 「ひかる」.
const CALL =
  /\bSkill\.run(?:\s*\(\s*(["'])([^"'\\#\n]+)\1\s*(?:\)|(?=,))|[ \t]+(["'])([^"'\\#\n]+)\3(?=[ \t]*(?:[\r\n;#},]|$|(?:if|unless|while|until|rescue|and|or|end)\b)))/g;

// The skills that the code runs with Skill.run("名前"), and whether it uses
// Skill in another way, whose skill the server cannot tell.
// - names: every call written, also in comments and strings, so that a call is
//   never missed when the code is read wrong (a skill sent that the code does
//   not run costs only its fetch).
// - coded: those outside comments and strings, as rubyCode reads them. Only
//   these are worth asking the LLM to write again.
// - other: Skill outside comments and strings, not in a call read, nor as
//   Skill.args; or a call with an argument that is not written as name: value.
export function skillCalls(code: string): { names: string[]; coded: string[]; other: boolean } {
  const { names, calls, other } = readCalls(code);
  return { names, coded: [...new Set(calls.map((c) => c.name))], other };
}

// What skillCalls tells, with each call outside comments and strings and the
// names of the arguments that it passes.
function readCalls(code: string): { names: string[]; calls: { name: string; args: string[] }[]; other: boolean } {
  const { plain, strings } = rubyCode(code);
  const bare = withoutStrings(plain, strings);
  const inString = (i: number) => strings.some(([start, end]) => i >= start && i < end);
  const rest = bare.split("");
  const calls: { name: string; args: string[] }[] = [];
  let unnamed = false;
  for (const m of plain.matchAll(CALL)) {
    if (inString(m.index)) continue;
    const args = m[0].endsWith(")") ? [] : argNames(plain, bare, m.index + m[0].length, m[2] !== undefined);
    if (args.includes(null)) unnamed = true;
    calls.push({ name: m[2] ?? m[4], args: args.filter((name) => name !== null) });
    rest.fill(" ", m.index, m.index + m[0].length);
  }
  // With those read without comments, such as Skill.run( # note\n "ひかる").
  const names = [...code.matchAll(CALL)].map((m) => m[2] ?? m[4]).concat(calls.map((c) => c.name));
  const uses = rest.join("").replace(/\bSkill\s*\.\s*args\b/g, "");
  return { names: [...new Set(names)], calls, other: unnamed || /\bSkill\b/.test(uses) };
}

// The names of the arguments that follow the skill's name in a call, from the
// comma at `from`, null for one that is not written as name: value. `plain` is
// the code without comments, and `bare` without its strings too.
function argNames(plain: string, bare: string, from: number, parens: boolean): (string | null)[] {
  const names: (string | null)[] = [];
  // The call ended with the name.
  if (!/^\s*,/.test(bare.slice(from))) return names;
  let depth = 0;
  for (let i = from; i < bare.length; i++) {
    const c = bare[i];
    if ("([{".includes(c)) {
      depth++;
    } else if (")]}".includes(c)) {
      if (depth-- === 0) break;
    } else if (depth > 0) {
      continue;
    } else if (c === ",") {
      // A comma after the last argument, which Ruby allows in parentheses.
      if (parens && /^\s*\)/.test(plain.slice(i + 1))) break;
      names.push(/^\s*([a-z_]\w*):(?!:)/.exec(bare.slice(i + 1))?.[1] ?? null);
    } else if (!parens && (c === ";" || (c === "\n" && !/,\s*$/.test(bare.slice(from, i))))) {
      break;
    }
  }
  return names;
}

// The code that rubyCode read, with its strings blanked out too. The } that
// ends a #{…} begins the next part of its string, and stays, as its { does.
function withoutStrings(plain: string, strings: [number, number][]): string {
  const bare = plain.split("");
  for (const [start, end] of strings) bare.fill(" ", plain[start] === "}" ? start + 1 : start, end);
  return bare.join("");
}

// The code without its comments and strings, each character in its place.
export function bareCode(code: string): string {
  const { plain, strings } = rubyCode(code);
  return withoutStrings(plain, strings);
}

// The code with its comments blanked out, and where its string literals are
// (quotes included). Only what LLM codes write is read: "…" with #{…} in it,
// '…', # comments and =begin…=end. Others (%w[], heredocs, regexps) count as code.
export function rubyCode(code: string): { plain: string; strings: [number, number][] } {
  const plain = code.split("");
  const strings: [number, number][] = [];
  const blank = (start: number, end: number) => plain.fill(" ", start, end);
  // The brace depths at which the #{…} in strings end.
  const interpolations: number[] = [];
  let braces = 0;
  let inString = false;
  let start = 0;
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (inString) {
      if (c === "\\") {
        i += 2;
      } else if (c === '"') {
        i++;
        strings.push([start, i]);
        inString = false;
      } else if (c === "#" && code[i + 1] === "{") {
        strings.push([start, i]);
        interpolations.push(braces++);
        i += 2;
        inString = false;
      } else {
        i++;
      }
      continue;
    }
    if ((i === 0 || code[i - 1] === "\n") && code.startsWith("=begin", i)) {
      const end = code.indexOf("\n=end", i);
      const stop = end < 0 ? code.length : lineEnd(code, end + 1);
      blank(i, stop);
      i = stop;
    } else if (c === "#") {
      const stop = lineEnd(code, i);
      blank(i, stop);
      i = stop;
    } else if (c === "'") {
      const from = i++;
      while (i < code.length && code[i] !== "'") i += code[i] === "\\" ? 2 : 1;
      i = Math.min(i + 1, code.length);
      strings.push([from, i]);
    } else if (c === '"') {
      start = i++;
      inString = true;
    } else {
      if (c === "{") braces++;
      if (c === "}" && --braces === interpolations[interpolations.length - 1]) {
        interpolations.pop();
        start = i;
        inString = true;
      }
      i++;
    }
  }
  if (inString) strings.push([start, code.length]);
  return { plain: plain.join(""), strings };
}

function lineEnd(code: string, from: number): number {
  const end = code.indexOf("\n", from);
  return end < 0 ? code.length : end;
}

// Whether Skill.run("名前") can run the skill, as names without quotes,
// backslashes, # or line ends go in the call as they are. Skills saved before
// names were checked may have them; replies send their source instead.
export function callableName(name: string): boolean {
  return /^[^"'\\#\n]+$/.test(name);
}

// The code that runs the skill with the arguments, which the reply sends in
// place of its source. Only for a name that callableName accepts.
export function skillRunCode(name: string, args: SkillArgValues = {}): string {
  return `Skill.run("${name}"${rubyArgs(args)})`;
}

// The skills that the code runs, and the skills that those run, down to
// MAX_SKILL_DEPTH. A skill that the code itself calls and the nui does not
// have is a SkillCallError; one that a skill calls, or that is only in a
// comment or a string, is a GoneSkill, so that Skill.run on the nui tells that
// it is missing. Each skill is in the list once.
export async function skillsRunBy(code: string, runner: SkillRunner, known: SkillWithVersion[] = []): Promise<(SkillRef | GoneSkill)[]> {
  const { names, calls, other } = readCalls(code);
  if (other) {
    throw new SkillCallError(
      'Skill can only be used as Skill.run("名前"), with the name of one of the skills written as a string, and its arguments, if any, as name: value.',
    );
  }
  const refs: (SkillRef | GoneSkill)[] = [];
  const seen = new Set<string>();
  let level = names;
  for (let depth = 1; depth <= MAX_SKILL_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const name of level) {
      if (seen.has(name)) continue;
      seen.add(name);
      const skill = known.find((s) => s.name === name) ?? (await runner.find(name));
      const callsOfIt = depth === 1 ? calls.filter((c) => c.name === name) : [];
      const asked = callsOfIt.length > 0;
      if (!skill) {
        if (asked) throw new SkillCallError(`Skill.run("${name}"): this nui has no skill of that name.`);
        console.warn({ skill: name, missing: true, depth });
        refs.push({ name, id: null });
        continue;
      }
      const problem = argsProblem(skill, callsOfIt.flatMap((c) => c.args), runner);
      if (problem) throw new SkillCallError(`Skill.run("${name}"): ${problem}`);
      // As the reply sends the source of a skill to a nui that does not keep them.
      const { code: source, problems } = await normalizeCodeKana(skill.version.source);
      if (problems.length > 0) {
        if (asked) throw new SkillCallError(`Skill.run("${name}"): the chip cannot say that skill, so do not run it.`);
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

// Why the code cannot pass the arguments of these names to the skill, or null.
function argsProblem({ version }: SkillWithVersion, names: string[], { passesArgs }: SkillRunner): string | null {
  if (names.length === 0) return null;
  if (!passesArgs) return "this nui cannot pass arguments to a skill.";
  const unknown = names.filter((name) => !version.args.some((a) => a.name === name));
  if (unknown.length === 0) return null;
  const known = version.args.map((a) => a.name).join(", ");
  return `the skill has no argument ${unknown.join(", ")}. ${known ? `Its arguments are: ${known}.` : "It takes no arguments."}`;
}
