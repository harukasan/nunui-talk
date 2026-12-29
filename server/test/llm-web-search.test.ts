import OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import { openAIWebSearcher, sayable } from "../src/llm/web-search";
import { WebSearchRequest } from "../src/schema";
import { Usage } from "../src/usage";

// A client whose API answers with the items, after a search unless told not to.
function clientWith(items: object[], searched = true) {
  const bodies: Record<string, any>[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(init?.body as string));
    return Response.json({
      id: "resp_1",
      object: "response",
      status: "completed",
      output: [
        ...(searched ? [{ type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", query: "q" } }] : []),
        {
          type: "message",
          id: "msg_1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: JSON.stringify({ items }), annotations: [] }],
        },
      ],
      usage: { input_tokens: 9000, output_tokens: 200, total_tokens: 9200 },
    });
  });
  return { client: new OpenAI({ apiKey: "test", fetch: fetch as unknown as typeof globalThis.fetch }), bodies, fetch };
}

const quiz = WebSearchRequest.parse({ question: "動物のクイズ", fields: { question: "問題", right: "答え" }, count: 2 });

describe("openAIWebSearcher", () => {
  it("searches once, and gives the fields under the names of the code", async () => {
    const { client, bodies } = clientWith([
      { f0: "いちばん/おおきい/どーぶつわ？", f1: "シロナガスクジラ。" },
      { f0: "きりんの/ほねわ/いくつ？", f1: "7" },
      { f0: "みっつめ", f1: "あまり" },
    ]);
    const usage = new Usage();
    const found = await openAIWebSearcher(client, "gpt-6.2-sol", "low", usage)(quiz, []);
    expect(found).toEqual([
      { question: "いちばん/おおきい/どーぶつわ？", right: "しろながすくじら" },
      { question: "きりんの/ほねわ/いくつ？", right: "7" },
    ]);
    expect(bodies[0]).toMatchObject({ tool_choice: "required", max_tool_calls: 1, reasoning: { effort: "low" } });
    const { properties } = bodies[0].text.format.schema.properties.items.items;
    expect(properties).toMatchObject({ f0: { description: "question: 問題" }, f1: { description: "right: 答え" } });
    expect(bodies[0].input[1].content).not.toContain("前に返したもの");
    expect(usage.toJSON()).toEqual([
      expect.objectContaining({ model: "gpt-6.2-sol", input: 9000, output: 200 }),
      expect.objectContaining({ model: "web_search", calls: 1 }),
    ]);
  });

  it("tells what was found before", async () => {
    const { client, bodies } = clientWith([]);
    expect(await openAIWebSearcher(client, "m")(quiz, [{ question: "まえの", right: "こたえ" }])).toBeNull();
    expect(bodies[0].input[1].content).toContain('前に返したもの:\n[{"question":"まえの","right":"こたえ"}]');
  });

  it("asks for one answer without fields", async () => {
    const { client } = clientWith([{ f0: "あしたわ/はれだよ。" }]);
    expect(await openAIWebSearcher(client, "m")(WebSearchRequest.parse({ question: "天気" }), [])).toEqual([{ answer: "あしたわ/はれだよ" }]);
  });

  it("leaves out a thing with a field that the nui cannot say", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = clientWith([{ f0: "東京わ？", f1: "あ" }, { f0: "よめる", f1: "い" }]);
    expect(await openAIWebSearcher(client, "m")(quiz, [])).toEqual([{ question: "よめる", right: "い" }]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("takes nothing that was answered without a search", async () => {
    const { client } = clientWith([{ f0: "あ", f1: "い" }], false);
    expect(await openAIWebSearcher(client, "m")(quiz, [])).toBeNull();
  });

  it("does not try again, as the nui stops waiting", async () => {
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
    ["なに？", "なに？"],
    ["「ぬい」！", "ぬい"],
    ["あっ", "あ"],
  ])("writes %s as %s", (text, kana) => {
    expect(sayable(text)).toBe(kana);
  });

  it("counts the numbers as the tags that the nui says", () => {
    const numbers = (n: number) => Array(n).fill("1").join("、");
    expect(sayable(numbers(50))).toBe(numbers(50));
    // 139 characters, and 1050 bytes on the nui.
    expect(sayable(numbers(70))).toBeNull();
  });

  it.each(["東京", "Rubyだよ", "", "。", "あ".repeat(300)])("refuses %s", (text) => {
    expect(sayable(text)).toBeNull();
  });
});
