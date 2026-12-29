import { describe, expect, it } from "vitest";
import { checkKana } from "../src/aquestalk/check";
import { longSayStrings, normalizeCodeKana } from "../src/aquestalk/code";
import { breakLong, MAX_MORAE, normalizeKana } from "../src/aquestalk/normalize";

describe("normalizeKana", () => {
  it("keeps kana that is already right", () => {
    for (const s of ["こんにちわ。", "きょーわ/なにして/あそぶ？", "りんごが/<NUMK VAL=3 COUNTER=こ>/あるね。", "いまわ/ごご/<NUMK VAL=1 COUNTER=じ>/<NUMK VAL=5 COUNTER=ふん>だよ。", "か'れし。"]) {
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

describe("breakLong", () => {
  // The longest run of morae without a pause, with small kana left out.
  const longest = (kana: string) => Math.max(...kana.split(/[。、？]/).map((s) => s.replace(/[/ゃゅょぁぃぅぇぉ]/g, "").length));

  // The chip answered E204 to both.
  it.each([
    "しようれいわ、だぶるくおーと/こもじえー/こもじえー/だぶるくおーと/どっと/えすゆーびー/まるかっこひらく/だぶるくおーと/こもじえー/だぶるくおーと/こんま/だぶるくおーと/こもじびー/だぶるくおーと/まるかっことじる。",
    "ぴこるびーこうしきさいとの/くらすすとりんぐ。ぎっとはぶのこうしきりぽじとり/ますたーぶらんちの/ぴこるびーれげっくすぷにある/れげっくすぷどっとあーるびー。",
  ])("writes 、 in what goes on for too long: %s", (kana) => {
    expect(longest(kana)).toBeGreaterThan(MAX_MORAE);
    const broken = normalizeKana(kana);
    expect(longest(broken)).toBeLessThanOrEqual(MAX_MORAE);
    expect(broken.replace(/[、/]/g, "")).toBe(kana.replace(/[、/]/g, ""));
    expect(checkKana(broken)).toEqual([]);
  });

  it("breaks at the last / before the limit, and leaves what is short", () => {
    const ten = "あ".repeat(10);
    expect(breakLong(`${ten}/${ten}/${ten}`)).toBe(`${ten}/${ten}/${ten}`);
    expect(breakLong(`${ten}/${ten}/${ten}/${ten}`)).toBe(`${ten}/${ten}/${ten}、${ten}`);
    expect(breakLong(`${ten}/${ten}。${ten}/${ten}`)).toBe(`${ten}/${ten}。${ten}/${ten}`);
  });

  it("counts the numbers, and leaves a phrase without /", () => {
    const twenty = "あ".repeat(20);
    expect(breakLong(`${twenty}/1234`)).toBe(`${twenty}、1234`);
    expect(breakLong(`${twenty}/<NUMK VAL=1234 COUNTER=えん>`)).toBe(`${twenty}、<NUMK VAL=1234 COUNTER=えん>`);
    expect(breakLong("あ".repeat(40))).toBe("あ".repeat(40));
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

  it("leaves the other strings alone, which may be compared with what listen heard", async () => {
    const code = 'hands = ["グー", "チョキ"]\nif listen.include?("リンゴ")\n  say("あった")\nend';
    expect(await rewrite(code)).toBe(code.replace("あった", "あった。"));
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

  it("leaves strings joined from literals alone", async () => {
    expect(await rewrite('say "ア" "イ"')).toBe('say "ア" "イ"');
  });

  it("takes self.say as say, but not say of another object", async () => {
    expect(await rewrite('self.say("ア")')).toBe('self.say("あ。")');
    expect(await rewrite('obj.say("ア")')).toBe('obj.say("ア")');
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

describe("longSayStrings", () => {
  it("tells the say strings longer than the nui says at a time", async () => {
    expect(await longSayStrings(`say("${"あ".repeat(341)}")`)).toEqual([]);
    expect(await longSayStrings(`say("${"あ".repeat(342)}")`)).toEqual([`"${"あ".repeat(20)}…": 1026`]);
  });

  it("leaves a string with escapes to the simulator", async () => {
    // 1025 bytes in the code, but the nui drops the newlines: 615 bytes.
    expect(await longSayStrings(`say("${"あ\\n".repeat(205)}")`)).toEqual([]);
  });
});
