import { normalizeCodeKana } from "../../aquestalk/code";

// The most bytes (UTF-8) of the source of one version, as it is saved.
export const MAX_SKILL_SOURCE = 64 * 1024;
// The most bytes of the compiled code of one version, which the nui keeps.
export const MAX_SKILL_CODE = 64 * 1024;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

// Why a source cannot be a skill: it is over MAX_SKILL_SOURCE bytes, before or
// after its say strings were rewritten, or the chip cannot read some of them.
export type SkillSourceProblem = { kind: "too_large"; bytes: number } | { kind: "unreadable"; problems: string[] };

// The source of a skill as it is saved: its say strings rewritten for the
// chip, at most MAX_SKILL_SOURCE bytes. Rewriting makes a source longer (a
// number becomes <NUMK VAL=...>), so the size is checked on what is saved.
// The dashboard and the coding agent both save through it.
export class SkillSource {
  private constructor(readonly text: string) {}

  static async create(source: string): Promise<SkillSource | SkillSourceProblem> {
    // Not rewritten when it is too large already.
    if (bytesOf(source) > MAX_SKILL_SOURCE) return { kind: "too_large", bytes: bytesOf(source) };
    const { code, problems } = await normalizeCodeKana(source);
    if (problems.length > 0) return { kind: "unreadable", problems };
    if (bytesOf(code) > MAX_SKILL_SOURCE) return { kind: "too_large", bytes: bytesOf(code) };
    return new SkillSource(code);
  }
}
