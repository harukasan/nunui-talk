import { describe, expect, it } from "vitest";
import { codeId, compileMrb, PICORUBY_REVISION } from "../src/picoruby/compile";

const RITE = [0x52, 0x49, 0x54, 0x45];

describe("compileMrb", () => {
  it("compiles the source as it is, for Skill.run to load", async () => {
    const result = await compileMrb('say "やっほー"\n');
    if (!result.ok) throw new Error(result.error);
    expect([...result.bytes].slice(0, 4)).toEqual(RITE);
    expect(result.id).toMatch(/^[0-9a-f]{16}$/);
    expect(result.id).toBe(await codeId('say "やっほー"\n'));
  });

  it("gives the same code the same id, and other code another", async () => {
    const a = await compileMrb("puts 1\n");
    const b = await compileMrb("puts 1\n");
    const c = await compileMrb("puts 2\n");
    if (!a.ok || !b.ok || !c.ok) throw new Error("did not compile");
    expect(a.id).toBe(b.id);
    expect(c.id).not.toBe(a.id);
  });

  it("tells the error at the line of the code", async () => {
    const result = await compileMrb("puts 1\ndef broken(\n");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/^2:/);
    expect(result.error).not.toContain("/code.rb");
  });

  it("changes the id with the PicoRuby revision", async () => {
    expect(PICORUBY_REVISION).toMatch(/^[0-9a-f]{40}$/);
    expect(await codeId("puts 1", "other")).not.toBe(await codeId("puts 1"));
  });
});
