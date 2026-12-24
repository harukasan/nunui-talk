import { describe, expect, it } from "vitest";
import { codeId, compileMrb, PICORUBY_REVISION, wrapForRunner } from "../src/llm/compile";

const RITE = [0x52, 0x49, 0x54, 0x45];

describe("compileMrb", () => {
  it("compiles the code wrapped as Runner.start does", async () => {
    const result = await compileMrb('say "やっほー"\n');
    if (!result.ok) throw new Error(result.error);
    expect([...result.bytes.slice(0, 4)]).toEqual(RITE);
    expect(result.id).toMatch(/^[0-9a-f]{16}$/);
    expect(result.id).toBe(await codeId(wrapForRunner('say "やっほー"\n')));
  });

  it("gives the same code the same id, and other code another", async () => {
    const a = await compileMrb("puts 1\n");
    const b = await compileMrb("puts 1\n");
    const c = await compileMrb("puts 2\n");
    if (!a.ok || !b.ok || !c.ok) throw new Error("did not compile");
    expect(a.id).toBe(b.id);
    expect(c.id).not.toBe(a.id);
  });

  it("tells the error at the line of the code, not of the wrapper", async () => {
    const result = await compileMrb("puts 1\ndef broken(\n");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/^2:/);
    expect(result.error).not.toContain("/code.rb");
  });

  it("wraps the code as Runner.start does, so that the code's task is known", () => {
    expect(wrapForRunner("puts 1")).toBe("Runner.enter\nbegin\nputs 1\nnil\nrescue Exception => e\ne\nend");
  });

  it("changes the id with the PicoRuby revision", async () => {
    expect(PICORUBY_REVISION).toMatch(/^[0-9a-f]{40}$/);
    const wrapped = wrapForRunner("puts 1");
    expect(await codeId(wrapped, "other")).not.toBe(await codeId(wrapped));
  });
});
