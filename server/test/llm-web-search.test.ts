import OpenAI from "openai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAIWebSearcher, sayable } from "../src/clients/openai/web-search";
import persona from "../src/prompts/persona.md";
import { WebSearchRequest } from "../src/schema";
import { Usage } from "../src/usage";

// A client whose API answers in turn: with the material that a search found
// (looks is how often it looked), then with each of the written items.
function clientWith(written: object[][], { material = "しらべた資料", looks = 1 } = {}) {
  const bodies: Record<string, any>[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const n = bodies.push(JSON.parse(init?.body as string));
    const text = n === 1 ? material : JSON.stringify({ items: written[n - 2] });
    return Response.json({
      id: `resp_${n}`,
      object: "response",
      status: "completed",
      output: [
        ...Array.from({ length: n === 1 ? looks : 0 }, (_, i) => ({
          type: "web_search_call",
          id: `ws_${i}`,
          status: "completed",
          action: { type: "search", query: "q" },
        })),
        {
          type: "message",
          id: `msg_${n}`,
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text, annotations: [] }],
        },
      ],
      usage: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 },
    });
  });
  return { client: new OpenAI({ apiKey: "test", fetch: fetch as unknown as typeof globalThis.fetch }), bodies, fetch };
}

const quiz = WebSearchRequest.parse({ question: "動物のクイズ", fields: { question: "問題", right: "答え" }, count: 2 });

describe("openAIWebSearcher", () => {
  it("searches, and then writes the fields from what was found with the persona", async () => {
    const written = [
      { f0: "いちばん/おおきい/どーぶつわ？", f1: "シロナガスクジラ。" },
      { f0: "きりんの/ほねわ/いくつ？", f1: "7" },
      { f0: "みっつめ", f1: "あまり" },
    ];
    const { client, bodies } = clientWith([written], { material: "最大の動物はシロナガスクジラ", looks: 2 });
    const usage = new Usage();
    const found = await openAIWebSearcher(client, "gpt-6.2-sol", "low", usage)(quiz, []);
    expect(found).toEqual([
      { question: "いちばん/おおきい/どーぶつわ？", right: "しろながすくじら" },
      { question: "きりんの/ほねわ/いくつ？", right: "7" },
    ]);
    expect(bodies).toHaveLength(2);
    const [search, write] = bodies;
    expect(search).toMatchObject({ tool_choice: "required", max_tool_calls: 3, reasoning: { effort: "low" } });
    expect(search.input[1].content).toContain("- right: 答え");
    expect(write.tools).toBeUndefined();
    expect(write.input[0].content).toContain(persona);
    expect(write.input[1].content).toContain("資料:\n最大の動物はシロナガスクジラ");
    const { properties } = write.text.format.schema.properties.items.items;
    expect(properties).toMatchObject({ f0: { description: "question: 問題" }, f1: { description: "right: 答え" } });
    expect(usage.toJSON()).toEqual([
      expect.objectContaining({ model: "gpt-6.2-sol", input: 2000, output: 400 }),
      expect.objectContaining({ model: "web_search", calls: 2 }),
    ]);
  });

  it("keeps the nui out of the search", async () => {
    const { client, bodies } = clientWith([[]]);
    await openAIWebSearcher(client, "m")(quiz, []);
    expect(JSON.stringify(bodies[0].input)).not.toMatch(/ぬい|小学生|高校生|ひらがな/);
  });

  it("tells both what was found before", async () => {
    const { client, bodies } = clientWith([[]]);
    expect(await openAIWebSearcher(client, "m")(quiz, [{ question: "まえの", right: "こたえ" }])).toBeNull();
    for (const body of bodies) expect(body.input[1].content).toContain('前に返したもの:\n[{"question":"まえの","right":"こたえ"}]');
  });

  it("asks for one answer without fields", async () => {
    const { client } = clientWith([[{ f0: "あしたわ/はれだよ。" }]]);
    expect(await openAIWebSearcher(client, "m")(WebSearchRequest.parse({ question: "天気" }), [])).toEqual([{ answer: "あしたわ/はれだよ" }]);
  });

  describe("with a field that the nui cannot say", () => {
    const first = [{ f0: "東京わ？", f1: "あ" }, { f0: "よめる", f1: "い" }];
    beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
    afterEach(() => vi.restoreAllMocks());

    it("has it written again", async () => {
      const { client, bodies } = clientWith([first, [{ f0: "とーきょーわ？", f1: "あ" }, { f0: "よめる", f1: "い" }]]);
      expect(await openAIWebSearcher(client, "m")(quiz, [])).toEqual([
        { question: "とーきょーわ？", right: "あ" },
        { question: "よめる", right: "い" },
      ]);
      expect(bodies[2].input[1].content).toContain("question: 東京わ？");
    });

    it("leaves it out when it is still there, or the second writing fails", async () => {
      const again = clientWith([first, [{ f0: "東京", f1: "あ" }]]);
      expect(await openAIWebSearcher(again.client, "m")(quiz, [])).toEqual([{ question: "よめる", right: "い" }]);
      expect(again.bodies).toHaveLength(3);
      const broken = clientWith([first]);
      const answer = broken.fetch.getMockImplementation()!;
      broken.fetch.mockImplementation(async (url, init) =>
        broken.bodies.length === 2 ? new Response("{}", { status: 500 }) : answer(url, init),
      );
      expect(await openAIWebSearcher(broken.client, "m")(quiz, [])).toEqual([{ question: "よめる", right: "い" }]);
    });
  });

  it("writes nothing that was answered without a search", async () => {
    const { client, bodies } = clientWith([[{ f0: "あ", f1: "い" }]], { looks: 0 });
    expect(await openAIWebSearcher(client, "m")(quiz, [])).toBeNull();
    expect(bodies).toHaveLength(1);
  });

  it("does not search again after a failure, as the nui stops waiting", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 500 }));
    const client = new OpenAI({ apiKey: "test", fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(openAIWebSearcher(client, "m")(quiz, [])).rejects.toThrow();
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("sayable", () => {
  it.each([
    ["ライオン", "らいおん"],
    ["きょーわ/はれ、12.5どだよ。", "きょーわ/はれ、12.5どだよ"],
    ["-3ど", "-3ど"],
    ["1,000えん", "1000えん"],
    ["1,234.5", "1234.5"],
    ["ごご/3:05から/12:00まで", "ごご/<NUMK VAL=3 COUNTER=じ><NUMK VAL=5 COUNTER=ふん>から/<NUMK VAL=12 COUNTER=じ>まで"],
    ["2026-12-29", "2026、12、29"],
    ["3-5こ", "3、5こ"],
    ["なに？", "なに？"],
    ["「ぬい」！", "ぬい"],
    ["あっ", "あ"],
    ["りんごが/<NUMK VAL=3 COUNTER=こ>/あるね。", "りんごが/<NUMK VAL=3 COUNTER=こ>/あるね"],
  ])("writes %s as %s", (text, kana) => {
    expect(sayable(text)).toBe(kana);
  });

  it("breaks what goes on for too long, over the numbers too", () => {
    expect(sayable(`${"あ".repeat(12)}/12/${"い".repeat(15)}`)).toBe(`${"あ".repeat(12)}/12、${"い".repeat(15)}`);
  });

  it("counts the numbers as the tags that the nui says", () => {
    const numbers = (n: number) => Array(n).fill("1").join("、");
    expect(sayable(numbers(50))).toBe(numbers(50));
    // 139 characters, and 1050 bytes on the nui.
    expect(sayable(numbers(70))).toBeNull();
  });

  it.each(["東京", "<b>あ", "Rubyだよ", "", "。", "あ".repeat(300)])("refuses %s", (text) => {
    expect(sayable(text)).toBeNull();
  });
});
