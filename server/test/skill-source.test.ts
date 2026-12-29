import { describe, expect, it } from "vitest";
import { MAX_SKILL_SOURCE, SkillSource } from "../src/models/skills/source";
import { bytesOf, growingSource } from "./sources";

describe("SkillSource", () => {
  it("keeps a source that is MAX_SKILL_SOURCE bytes once its say strings are rewritten", async () => {
    const { growth } = await growingSource(100);
    expect(growth).toBeGreaterThan(0);
    const { source } = await growingSource(MAX_SKILL_SOURCE - growth);
    const checked = await SkillSource.create(source);
    expect(checked).toBeInstanceOf(SkillSource);
    expect(bytesOf((checked as SkillSource).text)).toBe(MAX_SKILL_SOURCE);
  });

  it("refuses a source that the rewriting makes longer than MAX_SKILL_SOURCE bytes", async () => {
    const { source, growth } = await growingSource(MAX_SKILL_SOURCE);
    expect(await SkillSource.create(source)).toEqual({ kind: "too_large", bytes: MAX_SKILL_SOURCE + growth });
  });

  it("refuses a source that is too long already, and one the chip cannot read", async () => {
    expect(await SkillSource.create("#".repeat(MAX_SKILL_SOURCE + 1))).toEqual({ kind: "too_large", bytes: MAX_SKILL_SOURCE + 1 });
    expect(await SkillSource.create('say("天気")')).toMatchObject({ kind: "unreadable" });
  });
});
