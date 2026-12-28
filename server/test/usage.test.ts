import { describe, expect, it } from "vitest";
import { costOf, Usage } from "../src/usage";

describe("Usage", () => {
  it("adds up the tokens and audio of each model", () => {
    const usage = new Usage();
    usage.tokens("gpt-6.1-sol", { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 60 } });
    usage.tokens("gpt-6.1-sol", { input_tokens: 50, output_tokens: 5 });
    usage.audio("gpt-transcribe", 1.5);
    expect(usage.toJSON()).toEqual([
      { model: "gpt-6.1-sol", input: 150, cachedInput: 60, output: 25, audioSeconds: 0, calls: 0 },
      { model: "gpt-transcribe", input: 0, cachedInput: 0, output: 0, audioSeconds: 1.5, calls: 0 },
    ]);
  });
});

describe("Fast mode", () => {
  it("is counted apart, by the tier that served the response, and costs twice as much", () => {
    const usage = new Usage();
    const tokens = { input_tokens: 4000, output_tokens: 500, input_tokens_details: { cached_tokens: 3000 } };
    usage.tokens("gpt-6.2-sol", tokens, "fast");
    usage.tokens("gpt-6.2-sol", tokens, "priority");
    // Asked for in Fast mode, but served in Standard.
    usage.tokens("gpt-6.2-sol", tokens, "default");
    const [fast, standard] = usage.toJSON();
    expect([fast.model, fast.input, standard.model, standard.input]).toEqual(["gpt-6.2-sol (fast)", 8000, "gpt-6.2-sol", 4000]);
    expect(costOf(standard)).toBeCloseTo((1000 * 2 + 3000 * 0.1 + 500 * 10) / 1_000_000, 8);
    // Two responses at twice the price.
    expect(costOf(fast)).toBeCloseTo(4 * costOf(standard)!, 8);
  });
});

describe("costOf", () => {
  it("prices cached input lower", () => {
    // 4000 tokens, of which 3000 cached, and 500 out on gpt-6.1-sol.
    const cost = costOf({ model: "gpt-6.1-sol", input: 4000, cachedInput: 3000, output: 500, audioSeconds: 0, calls: 0 });
    expect(cost).toBeCloseTo((1000 * 2 + 3000 * 0.1 + 500 * 10) / 1_000_000);
  });

  it("prices the speech recognition by the minute", () => {
    expect(costOf({ model: "gpt-transcribe", input: 0, cachedInput: 0, output: 0, audioSeconds: 120, calls: 0 })).toBeCloseTo(0.009);
  });

  it("does not know a model without a price", () => {
    expect(costOf({ model: "gpt-unknown", input: 1, cachedInput: 0, output: 0, audioSeconds: 0, calls: 0 })).toBeNull();
  });
});

describe("web search", () => {
  it("is priced by the call", () => {
    const usage = new Usage();
    usage.calls("web_search", 2);
    expect(costOf(usage.toJSON()[0])).toBeCloseTo(0.02);
  });
});
