import { describe, expect, it, vi } from "vitest";
import { heardNumber, heardWord, numberIn, type Reader, wordIn } from "../src/clients/openai/read";

function fakeReader(): Reader {
  return {
    number: vi.fn(async () => 7),
    word: vi.fn(async () => "りんご"),
    answer: vi.fn(async () => null),
  };
}

describe("numberIn", () => {
  it.each([
    ["5です。", 5],
    ["５", 5],
    ["1,000", 1000],
    ["-3", -3],
    ["五", 5],
    ["二十三", 23],
    ["十", 10],
    ["百二", 102],
    ["三千", 3000],
    ["一万二千", 12000],
  ])("reads %s as %d", (text, number) => {
    expect(numberIn(text)).toBe(number);
  });

  it.each(["ななこ", "わかんない", "3か4", "五か六", "もう一回", "もう1回", "一緒に", "十分", "5個", "万歳", ""])("leaves %s to the LLM", (text) => {
    expect(numberIn(text)).toBeNull();
  });
});

describe("wordIn", () => {
  it.each([
    ["ゴリラ。", "ごりら"],
    ["ラッパ！", "らっぱ"],
    ["ボール", "ぼーる"],
  ])("reads %s as %s", (text, word) => {
    expect(wordIn(text)).toBe(word);
  });

  it.each(["林檎", "えっと、りんご", "りんご ごりら", "りんご", "らっぱだよ", "ラッパだよ", ""])("leaves %s to the LLM", (text) => {
    expect(wordIn(text)).toBeNull();
  });
});

describe("heardNumber and heardWord", () => {
  it("does not ask the LLM when the words tell", async () => {
    const reader = fakeReader();
    expect(await heardNumber("8です", reader)).toBe(8);
    expect(await heardWord("ゴリラ", reader)).toBe("ごりら");
    expect(reader.number).not.toHaveBeenCalled();
    expect(reader.word).not.toHaveBeenCalled();
  });

  it("asks the LLM when they do not", async () => {
    const reader = fakeReader();
    expect(await heardNumber("ななこ", reader)).toBe(7);
    expect(await heardWord("えっと、林檎", reader)).toBe("りんご");
  });

  it("hears nothing in an empty transcript", async () => {
    const reader = fakeReader();
    expect(await heardNumber("", reader)).toBeNull();
    expect(await heardWord("", reader)).toBeNull();
    expect(reader.number).not.toHaveBeenCalled();
  });
});
