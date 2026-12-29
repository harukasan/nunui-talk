import { describe, expect, it, vi } from "vitest";
import { heardChoice, matchChoice, normalize } from "../src/clients/openai/choose";

const CHOICES = ["ぐー", "ちょき", "ぱー"];

describe("normalize", () => {
  it("writes katakana and ー as the kana they are read as", () => {
    expect(normalize("グー！")).toBe(normalize("ぐう"));
    expect(normalize("パー")).toBe(normalize("ぱあ"));
    expect(normalize("おとーさん")).toBe(normalize("おとうさん"));
    expect(normalize("せんせー")).toBe(normalize("せんせい"));
  });

  it("keeps a vowel that is written twice", () => {
    expect(normalize("いい")).toBe("いい");
  });

  it("drops spaces and punctuation", () => {
    expect(normalize(" ちょ き、。")).toBe("ちょき");
  });
});

describe("matchChoice", () => {
  it("takes a choice that is all that was said", () => {
    expect(matchChoice("チョキ！", CHOICES)).toBe("ちょき");
    expect(matchChoice("ぐう", CHOICES)).toBe("ぐー");
  });

  it("leaves a choice inside other words to the LLM", () => {
    expect(matchChoice("じゃあ、チョキで", CHOICES)).toBeNull();
    expect(matchChoice("ぐーじゃない", CHOICES)).toBeNull();
    expect(matchChoice("きらい", ["いい", "だめ"])).toBeNull();
    expect(matchChoice("いしにする", CHOICES)).toBeNull();
  });
});

describe("heardChoice", () => {
  it("asks the LLM only when the words do not tell", async () => {
    const choose = vi.fn(async () => "ぐー");
    expect(await heardChoice("ちょき", CHOICES, choose)).toBe("ちょき");
    expect(choose).not.toHaveBeenCalled();
    expect(await heardChoice("いしにする", CHOICES, choose)).toBe("ぐー");
  });

  it("ignores an answer that is not a choice", async () => {
    expect(await heardChoice("いしにする", CHOICES, async () => "いし")).toBeNull();
  });
});
