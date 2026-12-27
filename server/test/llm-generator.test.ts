import { describe, expect, it } from "vitest";
import { finishedSpeech, skillInstructions, withoutLinks } from "../src/llm/generator";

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

describe("withoutLinks", () => {
  it("drops the links and URLs that the web search adds", () => {
    expect(withoutLinks("あたらしい/ぽけもんわ、はぶろーだよ。([famitsu.com](https://www.famitsu.com/a?utm_source=openai))")).toBe(
      "あたらしい/ぽけもんわ、はぶろーだよ。",
    );
    expect(withoutLinks("くもりだよ。[天気](https://tenki.jp/x) https://example.com/y")).toBe("くもりだよ。");
    expect(withoutLinks("こんにちわ。")).toBe("こんにちわ。");
  });
});

describe("skillInstructions", () => {
  it("lists the skills after the instructions, or nothing without skills", () => {
    expect(skillInstructions([])).toBe("");
    expect(skillInstructions()).toBe("");
    const text = skillInstructions([
      { name: "ひかる", summary: "ペンライトを光らせる" },
      { name: "うた", summary: "うたう" },
    ]);
    expect(text.startsWith("\n\n## このぬいのわざ")).toBe(true);
    expect(text).toContain("- ひかる: ペンライトを光らせる\n- うた: うたう");
    expect(text).toContain('Skill.run("名前")');
  });
});
