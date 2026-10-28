import { describe, expect, it, vi } from "vitest";
import { choose, matchChoice, normalize } from "../src/llm/choose";
import type { Generator } from "../src/llm/generator";

const CHOICES = ["ぐー", "ちょき", "ぱー"];

describe("normalize", () => {
  it("writes katakana and long vowels the same way", () => {
    expect(normalize("グー！")).toBe(normalize("ぐう"));
    expect(normalize("パー")).toBe(normalize("ぱあ"));
    expect(normalize("おとうさん")).toBe(normalize("おとーさん"));
  });

  it("drops spaces and punctuation", () => {
    expect(normalize(" ちょ き、。")).toBe("ちょき");
  });
});

describe("matchChoice", () => {
  it("finds the choice in what was said", () => {
    expect(matchChoice("じゃあ、チョキで", CHOICES)).toBe("ちょき");
    expect(matchChoice("ぐう", CHOICES)).toBe("ぐー");
  });

  it("does not choose when none or several are said", () => {
    expect(matchChoice("いしにする", CHOICES)).toBeNull();
    expect(matchChoice("ぐーかぱーかな", CHOICES)).toBeNull();
  });
});

describe("choose", () => {
  function generator(choice: string | null) {
    return { reply: vi.fn(), fix: vi.fn(), choose: vi.fn(async () => choice) } as unknown as Generator & {
      choose: ReturnType<typeof vi.fn>;
    };
  }

  it("asks the LLM only when the words do not tell", async () => {
    const llm = generator("ぐー");
    expect(await choose("ちょき", CHOICES, llm)).toBe("ちょき");
    expect(llm.choose).not.toHaveBeenCalled();
    expect(await choose("いしにする", CHOICES, llm)).toBe("ぐー");
  });

  it("ignores an answer that is not a choice", async () => {
    expect(await choose("いしにする", CHOICES, generator("いし"))).toBeNull();
  });
});
