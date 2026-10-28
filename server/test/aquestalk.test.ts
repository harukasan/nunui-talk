import { describe, expect, it } from "vitest";
import { checkKana } from "../src/aquestalk/check";
import { normalizeKana } from "../src/aquestalk/normalize";

describe("normalizeKana", () => {
  it("keeps kana that is already right", () => {
    for (const s of ["こんにちわ。", "きょーわ/なにして/あそぶ？", "りんごが/<NUMK VAL=3 COUNTER=こ>/あるね。", "か'れし。"]) {
      expect(normalizeKana(s)).toBe(s);
    }
  });

  it("writes katakana and small vowels as AquesTalk reads them", () => {
    expect(normalizeKana("コンピューター")).toBe("こんぴゅーたー。");
    expect(normalizeKana("ねぇ、すごぉい")).toBe("ねー、すごーい。");
    expect(normalizeKana("ぱーてぃー")).toBe("ぱーていー。");
    expect(normalizeKana("ヴァイオリン")).toBe("ばいおりん。");
    expect(normalizeKana("ちぢむ、つづく")).toBe("ちじむ、つずく。");
    expect(normalizeKana("なな\u305f\u3099よ。")).toBe("ななだよ。");
  });

  it("turns numbers into NUMK tags and leaves tags alone", () => {
    expect(normalizeKana("3かい/なったよ")).toBe("<NUMK VAL=3>かい/なったよ。");
    expect(normalizeKana("１２こ")).toBe("<NUMK VAL=12>こ。");
    expect(normalizeKana("<NUM VAL=0123>だよ。")).toBe("<NUM VAL=0123>だよ。");
  });

  it("drops spaces, line breaks and symbols it cannot read", () => {
    expect(normalizeKana("やった！\nうれしい〜♪ 「ほんと」…")).toBe("やった。うれしいーほんと。");
  });

  it("follows the limits on the order of the symbols", () => {
    expect(normalizeKana("。、あっ。")).toBe("あ。");
    expect(normalizeKana("えっっと、ーか")).toBe("えっと、か。");
    expect(normalizeKana("いいね。。")).toBe("いいね。");
    expect(normalizeKana("いい/、ね")).toBe("いい、ね。");
    expect(normalizeKana("か'れ'し")).toBe("か'れし。");
  });

  it("leaves what rules cannot fix for checkKana", () => {
    expect(checkKana(normalizeKana("今日はいい天気"))).not.toEqual([]);
  });

  it("does not start or end a sentence in a fragment", () => {
    expect(normalizeKana("ぽん。ぬいわ、", { fragment: true })).toBe("ぽん。ぬいわ、");
    expect(normalizeKana("かい", { fragment: true })).toBe("かい");
  });
});

describe("checkKana", () => {
  it("accepts what normalizeKana writes", () => {
    for (const s of ["ねぇ", "コンピューター", "3かい", "やった！\nうれしい〜", "えっっと、ーか", "ふぁいるお/ほぞん、"]) {
      expect(checkKana(normalizeKana(s))).toEqual([]);
    }
  });

  it("reports characters and tags it cannot read", () => {
    expect(checkKana("きょうわ/天気。")).toEqual(['a character it cannot read "天" at 5', 'a character it cannot read "気" at 6']);
    expect(checkKana("<ALPHA VAL=abc>。")).toEqual(['a tag it does not know "<ALPHA VAL=abc>" at 0']);
    expect(checkKana("ぐぃっと。")).toContain('a character it cannot read "ぃ" at 1');
  });

  it("reports the orders that §3.8 forbids", () => {
    expect(checkKana("あっ。")).toEqual(['a delimiter after っ "。" at 2']);
    expect(checkKana("えっっと。")).toEqual(['っ after っ "っ" at 2']);
    expect(checkKana("ーか。")).toEqual(['ー at the start of a phrase "ー" at 0']);
    expect(checkKana("ひと'つの'あくせんと。")).toEqual([`a second accent mark in a phrase "'" at 5`]);
    expect(checkKana("おわらない")).toEqual(["no delimiter at the end"]);
  });

  it("lets a fragment start and end anywhere", () => {
    expect(checkKana("かい", { fragment: true })).toEqual([]);
  });
});
