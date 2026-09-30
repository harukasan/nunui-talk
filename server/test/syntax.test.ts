import { describe, expect, it } from "vitest";
import { checkSyntax } from "../src/syntax";

describe("checkSyntax", () => {
  it("accepts valid code", async () => {
    expect(await checkSyntax("3.times { |i| Buzzer.tone(880, 100) }")).toEqual({ ok: true });
  });

  it("reports a syntax error", async () => {
    const result = await checkSyntax("def (");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("syntax error");
  });

  it("does not report undefined constants", async () => {
    // NameError only happens at run time on the device.
    expect(await checkSyntax("Buzer.tone(1, 1)")).toEqual({ ok: true });
  });
});
