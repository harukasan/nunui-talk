import { z } from "zod";

// The arguments of a skill: what a call may tell it, so that it does not have
// to ask (「String#subをしらべて」). Each version declares its own. They reach
// the skill as Skill.run("名前", method: "String#sub"), and it reads them with
// Skill.args[:method]. Every argument may be left out: the skill then asks the
// speaker, or does what it always does.

// The number of the device API from which a nui passes arguments to a skill.
export const SKILL_ARGS_API = 8;

// Whether the nui can pass arguments to the skills that it runs.
export function passesSkillArgs({ api }: { api?: number }): boolean {
  return (api ?? 1) >= SKILL_ARGS_API;
}

export const SKILL_ARG_TYPES = ["string", "integer"] as const;

// The most arguments of a skill, and the most characters of a description and
// of a value.
export const MAX_SKILL_ARGS = 5;
export const MAX_ARG_DESCRIPTION = 100;
export const MAX_ARG_VALUE = 200;
// The largest integer: the nui's Ruby has integers of 32 bits.
const MAX_INTEGER = 1_000_000_000;
// A name is a keyword in the call, so only what Ruby takes as one.
const ARG_NAME = /^[a-z][a-z0-9_]{0,31}$/;

export const SkillArg = z.object({
  name: z.string(),
  type: z.enum(SKILL_ARG_TYPES),
  // One line of what it is and how to write it, which the conversation's LLM reads.
  description: z.string(),
});
export type SkillArg = z.infer<typeof SkillArg>;

// The values of a call, by the names of the arguments.
export type SkillArgValues = Record<string, string | number>;

// Why the arguments cannot be declared, for the one who wrote them, or null.
// Like the summary, the descriptions are read by the conversation's LLM among
// its instructions.
export function skillArgsProblem(args: SkillArg[]): string | null {
  if (args.length > MAX_SKILL_ARGS) return `引数は${MAX_SKILL_ARGS}個までです。`;
  if (new Set(args.map((a) => a.name)).size < args.length) return "同じ名前の引数があります。";
  for (const { name, description } of args) {
    if (!ARG_NAME.test(name)) return `引数の名前「${name}」は、英小文字で始まる、英小文字と数字と_だけの32文字までにします。`;
    const text = description.trim();
    if (text === "" || /[\r\n]/.test(text) || [...text].length > MAX_ARG_DESCRIPTION) {
      return `引数 ${name} の説明は、改行のない1行で、${MAX_ARG_DESCRIPTION}文字までにします。`;
    }
    if (/https?:\/\//i.test(text)) return `引数 ${name} の説明にURLは入れません。`;
  }
  return null;
}

// The value as the type takes it, or null when it is not one.
function valueOf(type: SkillArg["type"], text: string): string | number | null {
  if (type === "integer") {
    const digits = text.normalize("NFKC").trim();
    if (!/^[-+]?\d+$/.test(digits)) return null;
    const value = Number(digits);
    return Math.abs(value) <= MAX_INTEGER ? value : null;
  }
  const value = text.trim();
  return value === "" || [...value].length > MAX_ARG_VALUE ? null : value;
}

// The values that the LLM gave for the arguments of a skill. One that the
// skill does not take, or that is not of its type, is left out: the skill asks
// for it, which is sooner than asking the LLM again.
export function skillArgValues(declared: SkillArg[], given: { name: string; value: string }[]): SkillArgValues {
  const values: SkillArgValues = {};
  for (const { name, value } of given) {
    const arg = declared.find((a) => a.name === name);
    const read = arg ? valueOf(arg.type, value) : null;
    if (read === null) console.warn({ skillArgDropped: name, value });
    else values[name] = read;
  }
  return values;
}

// A value as Ruby writes it. JSON's escapes are Ruby's too, and # is escaped
// where Ruby would interpolate.
function rubyLiteral(value: string | number): string {
  return JSON.stringify(value).replace(/#(?=[{$@])/g, "\\#");
}

// The arguments in a call, after the name: `, method: "String#sub"`.
export function rubyArgs(values: SkillArgValues): string {
  return Object.entries(values)
    .map(([name, value]) => `, ${name}: ${rubyLiteral(value)}`)
    .join("");
}

// Why the source does not read its arguments as they are declared, or null.
// `code` is the source without its comments and strings.
export function argsReadProblem(code: string, args: SkillArg[]): string | null {
  if (args.length === 0) {
    return /\bSkill\s*\.\s*args\b/.test(code) ? "Skill.args を使うなら、引数を submit の args に書いてください。" : null;
  }
  for (const [, name] of code.matchAll(/\bSkill\s*\.\s*args\s*\[\s*:(\w+)/g)) {
    if (!args.some((a) => a.name === name)) return `Skill.args[:${name}] を読んでいますが、submit の args に ${name} がありません。`;
  }
  if (!/\bSkill\s*\.\s*args\b/.test(code)) return "submit の args に引数がありますが、コードが Skill.args を読んでいません。";
  for (const { name } of args) {
    if (!new RegExp(`(^|[^:\\w]):${name}\\b`).test(code)) return `引数 ${name} を、コードが Skill.args[:${name}] で読んでいません。`;
  }
  return null;
}

// Why the arguments that a scenario gives are not those of the skill, or null.
export function scenarioArgsProblem(given: unknown, args: SkillArg[]): string | null {
  if (given === undefined || given === null) return null;
  if (typeof given !== "object" || Array.isArray(given)) return "args は、引数の名前と値のオブジェクトです";
  for (const [name, value] of Object.entries(given)) {
    const arg = args.find((a) => a.name === name);
    if (!arg) return `args の ${name} は、submit の args にない引数です`;
    if (arg.type === "integer" ? !Number.isInteger(value) : typeof value !== "string") return `args の ${name} が ${arg.type} ではありません`;
  }
  return null;
}
