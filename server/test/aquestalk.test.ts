import { describe, expect, it } from "vitest";
import { checkKana } from "../src/aquestalk/check";
import { normalizeCodeKana } from "../src/aquestalk/code";
import { fixKana, normalizeKana } from "../src/aquestalk/normalize";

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

  it("leaves the start or the end of a part of a string alone", () => {
    expect(normalizeKana("。ぬいわ、", { start: false, end: false })).toBe("。ぬいわ、");
    expect(normalizeKana("かい", { end: false })).toBe("かい");
    expect(normalizeKana("あっ", { start: false })).toBe("あ。");
  });

  it("reads thousands, times and negative numbers", () => {
    expect(normalizeKana("1,000えん")).toBe("<NUMK VAL=1000>えん。");
    expect(normalizeKana("3:00に")).toBe("<NUMK VAL=3 COUNTER=じ>に。");
    expect(normalizeKana("7:05")).toBe("<NUMK VAL=7 COUNTER=じ><NUMK VAL=5 COUNTER=ふん>。");
    expect(normalizeKana("-5ど")).toBe("まいなす<NUMK VAL=5>ど。");
    expect(normalizeKana("3.5")).toBe("<NUMK VAL=3.5>。");
  });

  it("joins dakuten written apart and reads half-width katakana", () => {
    expect(normalizeKana("ハ゛ス")).toBe("ばす。");
    expect(normalizeKana("ｺﾝﾆﾁﾜ")).toBe("こんにちわ。");
  });

  it("keeps a right accent mark after a wrong one, and ？ after 。", () => {
    expect(normalizeKana("'か'れし")).toBe("か'れし。");
    expect(normalizeKana("ね。？")).toBe("ね？");
  });

  it("ends with 。 instead of a delimiter that cannot end", () => {
    expect(normalizeKana("いい/")).toBe("いい。");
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
    expect(checkKana("おわらない")).toEqual(["no 。, ？ or 、 at the end"]);
  });

  it("lets a part of a string start and end anywhere", () => {
    expect(checkKana("ーかい", { start: false, end: false })).toEqual([]);
  });

  it("wants 。, ？ or 、 at the end", () => {
    expect(checkKana("いい/")).toEqual(["no 。, ？ or 、 at the end"]);
  });
});

describe("fixKana", () => {
  it("fixes only the kana", () => {
    expect(fixKana("グー!")).toBe("ぐー!");
    expect(fixKana("ねぇ 3")).toBe("ねー 3");
  });
});

describe("normalizeCodeKana", () => {
  const rewrite = async (code: string) => (await normalizeCodeKana(code)).code;

  it("normalizes a say string as a whole sentence", async () => {
    expect(await rewrite('say("あっ")')).toBe('say("あ。")');
    expect(await rewrite('say "ネェ"')).toBe('say "ねー。"');
    expect(await rewrite("say('いい/')")).toBe("say('いい。')");
  });

  it("follows the edge rules only at the ends of the whole string", async () => {
    const { code, problems } = await normalizeCodeKana('say("ぬいわ、#{mine}。ーか")');
    expect(code).toBe('say("ぬいわ、#{mine}。か。")');
    expect(problems).toEqual([]);
  });

  it("keeps #{...} with quotes, $ and nested strings as they are", async () => {
    expect(await rewrite('say("#{ok ? "はい" : "いいえ"}だよ")')).toBe('say("#{ok ? "はい" : "いいえ"}だよ。")');
    expect(await rewrite('say("#{$&}ネ")')).toBe('say("#{$&}ね。")');
  });

  it("keeps a tag with #{...} inside", async () => {
    const { code, problems } = await normalizeCodeKana('say("りんごが<NUMK VAL=#{n} COUNTER=こ>あるね")');
    expect(code).toBe('say("りんごが<NUMK VAL=#{n} COUNTER=こ>あるね。")');
    expect(problems).toEqual([]);
    expect(await rewrite('say("#{n}")')).toBe('say("#{n}")');
  });

  it("fixes the kana of other strings without checking them", async () => {
    const { code, problems } = await normalizeCodeKana('hands = ["グー", "チョキ", "パー"]\nputs "漢字"');
    expect(code).toBe('hands = ["ぐー", "ちょき", "ぱー"]\nputs "漢字"');
    expect(problems).toEqual([]);
  });

  it("reports a say string the chip cannot read", async () => {
    expect((await normalizeCodeKana('say("天気")')).problems).toEqual([
      'the say string "天気": a character it cannot read "天" at 0',
      'the say string "天気": a character it cannot read "気" at 1',
    ]);
  });

  it("leaves escapes, heredocs, comments and code that does not parse alone", async () => {
    expect(await rewrite('say("あ\\n")')).toBe('say("あ\\n")');
    expect(await rewrite("say <<~EOS\n  カ\nEOS\n")).toBe("say <<~EOS\n  カ\nEOS\n");
    expect(await rewrite('# say("カ")\nx = 1')).toBe('# say("カ")\nx = 1');
    expect(await rewrite('say("カ"')).toBe('say("カ"');
  });

  it("leaves a heredoc alone, which runs up to its terminator", async () => {
    expect(await rewrite("say <<EOS\nカ\nEOS\n")).toBe("say <<EOS\nカ\nEOS\n");
  });

  it("takes strings joined from literals as other strings", async () => {
    const { code, problems } = await normalizeCodeKana('say "ア" "イ"');
    expect(code).toBe('say "あ" "い"');
    expect(problems).toEqual([]);
  });

  it("takes self.say as say, but not say of another object", async () => {
    expect(await rewrite('self.say("ア")')).toBe('self.say("あ。")');
    expect(await rewrite('obj.say("ア")')).toBe('obj.say("あ")');
  });

  it("leaves a string with U+E000 alone", async () => {
    const odd = `say("${String.fromCodePoint(0xe000)}ア#{x}")`;
    expect(await rewrite(odd)).toBe(odd);
  });

  it("reads strings that a scanner would get wrong", async () => {
    expect(await rewrite('say(%q(カ))')).toBe('say(%q(か。))');
    expect(await rewrite('x = "a#b"; say("ネ")')).toBe('x = "a#b"; say("ね。")');
  });
});
