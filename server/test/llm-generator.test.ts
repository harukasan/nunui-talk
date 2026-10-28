import { describe, expect, it } from "vitest";
import { finishedSpeech } from "../src/llm/generator";

describe("finishedSpeech", () => {
  it("waits until the speech string is closed", () => {
    expect(finishedSpeech('{"speech":"さんぷん')).toBeNull();
    expect(finishedSpeech('{"speech":"さんぷんごに/ならすね。"')).toBe("さんぷんごに/ならすね。");
    expect(finishedSpeech('{"speech":"さんぷんごに/ならすね。","code":"sleep')).toBe("さんぷんごに/ならすね。");
  });

  it("reads escapes and allows spaces", () => {
    expect(finishedSpeech(' { "speech" : "a\\"b\\\\c\\u3042" ')).toBe('a"b\\cあ');
    expect(finishedSpeech('{"speech":"a\\"')).toBeNull();
  });

  it("needs speech to come first", () => {
    expect(finishedSpeech('{"code":null,"speech":"x"')).toBeNull();
  });
});
