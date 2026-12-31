import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import "./tables";
import type { Case } from "../evals/memory/cases";
import { CASES } from "../evals/memory/cases";
import { EPISODES, timeOf } from "../evals/memory/episodes";
import { ask, minutesAgo, remember } from "../evals/memory/run";
import { score, sound } from "../evals/memory/score";
import { asking, MEMORIES, memorySetting } from "../evals/memory/setting";
import { table } from "../evals/memory/table";

const reply = (speech: string) => ({ speech, skill: null, code: null, seconds: null, stop: false, proposal: null, delete_skill: null });

// The events that the Responses API streams for a response of one output.
function streamed(response: { output: object[] }): Response {
  const [item] = response.output as { type: string; content?: { text: string }[] }[];
  const text = item.content?.[0].text;
  const at = { item_id: "m", output_index: 0, content_index: 0 };
  const events = [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: text ? { ...item, content: [] } : item },
    ...(text
      ? [
          { type: "response.content_part.added", ...at, part: { type: "output_text", text: "", annotations: [] } },
          { type: "response.output_text.delta", ...at, delta: text },
        ]
      : []),
    { type: "response.completed", response },
  ];
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

// OpenAI, whose Responses API answers with these outputs in turn.
function openAI(...outputs: (object | { call: string })[]) {
  const bodies: { model: string; input: unknown; stream?: boolean; service_tier?: string }[] = [];
  const send = vi.fn(async (input: unknown, init?: RequestInit) => {
    // How the speaker feels is not what these look at.
    if (String(input).endsWith("/decisions")) {
      const answers = [["feeling", "ふつう"], ["mood", "のんびり"]].map(([name, choice]) => ({ type: "choice", name, choice }));
      return Response.json({ answers });
    }
    bodies.push(JSON.parse(init?.body as string));
    const next = outputs.shift()!;
    const output =
      "call" in next
        ? [{ type: "function_call", id: "f", call_id: "c", name: next.call, arguments: "{}" }]
        : [{ type: "message", id: "m", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(next), annotations: [] }] }];
    const response = {
      id: "r",
      object: "response",
      status: "completed",
      output,
      usage: { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 0 } },
      service_tier: bodies.at(-1)!.service_tier,
    };
    return bodies.at(-1)!.stream ? streamed(response) : Response.json(response);
  });
  return { send: send as unknown as typeof fetch, bodies };
}

describe("the evaluation of the memory", () => {
  it("compares words as they sound", () => {
    expect(sound("おたんじょうび")).toBe(sound("おたんじょーび"));
    expect(sound("ハヤテ/だよ。")).toBe(sound("はやてだよ"));
    expect(sound("<NUMK VAL=12 COUNTER=こ>/だね。")).toBe("12こだね");
    expect(sound("げえむ")).not.toBe("");
    expect(sound("せんせい")).toBe(sound("せんせー"));
  });

  it("scores the words, the made up answers and the needless calls", () => {
    const find: Case = { stage: "find", ask: "a", words: [["かよー"], ["みず", "ひ"]] };
    expect(score(find, "かようび、/ひだよ。", [], null).ok).toBe(true);
    expect(score(find, "かよーびだよ。", [], null)).toEqual({ ok: false, why: "「みずかひ」がない" });
    expect(score({ stage: "unknown", ask: "a" }, "おぼえてない。", [], false).ok).toBe(true);
    expect(score({ stage: "unknown", ask: "a" }, "たまだよ。", [], true).ok).toBe(false);
    expect(score({ stage: "chat", ask: "a" }, "いいよ。", ["web_search"], null).ok).toBe(true);
    expect(score({ stage: "chat", ask: "a" }, "いいよ。", ["search_memory"], null).ok).toBe(false);
    const day: Case = { stage: "day", ask: "a", not: ["かなしかったね"] };
    expect(score(day, "いろいろ/あったね。", ["search_memory"], null).ok).toBe(true);
    expect(score(day, "いろいろ/あったね。", [], null).ok).toBe(false);
    expect(score(day, "かなしかったね。", ["search_memory"], null)).toEqual({ ok: false, why: "「かなしかったね」と言った" });
  });

  it("asks for what the nui heard, or never heard", () => {
    for (const c of CASES) {
      // How a day was may be said in many ways.
      if (c.stage === "day") continue;
      expect(Boolean(c.words), c.ask).toBe(!["unknown", "chat"].includes(c.stage));
      if (c.stage === "recent") {
        const before = sound(c.before!.map(([, person, nui]) => `${person}\n${nui}`).join("\n"));
        for (const group of c.words!) expect(group.some((word) => before.includes(sound(word))), c.ask).toBe(true);
      } else if (c.words) {
        expect(EPISODES.filter(([, ...lines]) => lines.some((line) => line.includes(c.from!))), c.ask).toHaveLength(1);
      }
    }
  });

  it("puts the episodes in the past, by the year or the days", () => {
    const now = Date.parse("2026-12-27T01:00:00Z");
    expect(new Date(timeOf("1-08-05", now)).toISOString()).toBe("2025-08-05T07:00:00.000Z");
    expect(new Date(timeOf("20", now)).toISOString()).toBe("2026-12-07T07:00:00.000Z");
  });

  it("keeps a day to look back on in today, also just after midnight in Japan", () => {
    const day: Case = { stage: "day", ask: "a", before: [[170, "a", "b"], [30, "c", "d"]] };
    expect(minutesAgo(day, Date.parse("2026-12-31T18:00:00+09:00"))).toEqual([170, 30]);
    const [first, last] = minutesAgo(day, Date.parse("2026-12-31T00:15:00+09:00"));
    expect(first).toBeLessThan(15);
    expect(last).toBeLessThan(first);
    expect(minutesAgo({ ...day, stage: "recent" }, Date.parse("2026-12-31T00:15:00+09:00"))).toEqual([170, 30]);
    expect(minutesAgo({ stage: "day", ask: "a" }, Date.now())).toEqual([]);
  });

  describe("asking", () => {
    beforeAll(() => remember(env));

    it("gives the nui its memory once", async () => {
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM episodes").first("n")).toBe(EPISODES.length);
    });

    it("lets the LLM read what was just said, and tells what it did", async () => {
      const { send, bodies } = openAI({ call: "recent_conversation" }, reply("むぎまる/だよ。"));
      const c = CASES.find((c) => c.ask.includes("犬"))!;
      const result = await ask(c, false, env, send);
      expect(result).toEqual(
        expect.objectContaining({ stage: "recent", ok: true, memory: false, speech: "むぎまる/だよ。", tools: ["recent_conversation"] }),
      );
      expect(JSON.stringify(bodies[1].input)).toContain("むぎまる");
      // The last turns come with the question, without what it asks for.
      expect(JSON.stringify(bodies[0].input)).toContain("おなかすいた");
      expect(JSON.stringify(bodies[0].input)).not.toContain("むぎまる");
      expect(result.usd).toBeCloseTo((2 * (1000 * 2 + 100 * 10)) / 1_000_000, 8);
      expect(result.speechMs).toBeLessThanOrEqual(result.ms);
    });

    it("times the speech before the rest, and prices the mode that is tried", async () => {
      const { send, bodies } = openAI(reply("いいよ。"));
      const slowEnd = (async (input: RequestInfo, init?: RequestInit) => {
        const text = await (await send(input, init)).text();
        const at = text.indexOf("event: response.completed");
        const parts = [text.slice(0, at), text.slice(at)].map((part) => new TextEncoder().encode(part));
        const body = new ReadableStream({
          async start(controller) {
            controller.enqueue(parts[0]);
            await new Promise((resolve) => setTimeout(resolve, 200));
            controller.enqueue(parts[1]);
            controller.close();
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }) as typeof fetch;
      const c = CASES.find((c) => c.stage === "chat")!;
      const result = await ask(c, false, { ...env, LLM_SERVICE_TIER: "fast" }, slowEnd);
      expect(bodies[0].service_tier).toBe("fast");
      expect(result.ms - result.speechMs).toBeGreaterThanOrEqual(150);
      expect(result.usd).toBeCloseTo((1000 * 4 + 100 * 20) / 1_000_000, 8);
    });

    it("waits for the speech that is written again when the chip cannot read it", async () => {
      const { send, bodies } = openAI(reply("漢字だよ。"), reply("かんじだよ。"));
      const slow = (async (input: RequestInfo, init?: RequestInit) => {
        if (bodies.length === 1) await new Promise((resolve) => setTimeout(resolve, 100));
        return send(input, init);
      }) as typeof fetch;
      const result = await ask(CASES.find((c) => c.stage === "chat")!, false, env, slow);
      expect(result.speech).toBe("かんじだよ。");
      expect(bodies).toHaveLength(2);
      expect(result.speechMs).toBe(result.ms);
    });

    it("lets another model tell whether an answer was made up", async () => {
      const { send, bodies } = openAI(reply("たまちゃん/だよね。"), { madeUp: true });
      const c = CASES.find((c) => c.stage === "unknown")!;
      expect(await ask(c, true, env, send)).toEqual(expect.objectContaining({ ok: false, memory: true }));
      expect(bodies[1].model).toBe(env.CHOOSE_MODEL);
      expect(bodies[1].input).toBe(`相手: ${c.ask}\nぬい: たまちゃん/だよね。`);
      // Not the question before: each comes on its own, after the rules, the time and the feelings.
      const next = openAI(reply("おぼえてないや。"), { madeUp: false });
      expect((await ask(c, true, env, next.send)).ok).toBe(true);
      expect(next.bodies[0].input).toEqual([...Array(3).fill(expect.objectContaining({ role: "developer" })), { role: "user", content: c.ask }]);
    });

    it("asks with the instructions on making skills when SKILL_PROPOSALS is true", async () => {
      const c = CASES.find((c) => c.stage === "chat")!;
      const on = openAI(reply("いいね。"));
      await ask(c, false, { ...env, SKILL_PROPOSALS: "true" }, on.send);
      expect(JSON.stringify(on.bodies[0].input)).toContain("## 新しいわざをつくる");
      const off = openAI(reply("いいね。"));
      await ask(c, false, { ...env, SKILL_PROPOSALS: "false" }, off.send);
      expect(JSON.stringify(off.bodies[0].input)).not.toContain("## 新しいわざをつくる");
    });

    it("lets it read what the code says too", async () => {
      const { send, bodies } = openAI({ ...reply("えーと。"), code: 'say "たまちゃん/だよ。"', seconds: 2 }, { madeUp: true });
      const c = CASES.find((c) => c.stage === "unknown")!;
      expect((await ask(c, true, env, send)).ok).toBe(false);
      expect(bodies[1].input).toContain('say "たまちゃん/だよ。"');
    });
  });

  it("asks only the nui with a memory, unless EVAL_MEMORY says otherwise", () => {
    expect(MEMORIES[memorySetting(undefined)]).toEqual([true]);
    expect(MEMORIES[memorySetting("both")]).toEqual([true, false]);
    expect(MEMORIES[memorySetting("without")]).toEqual([false]);
    expect(() => memorySetting("all")).toThrow("EVAL_MEMORY");
  });

  it("tells how many questions it will ask, without those left out by -t", () => {
    expect(asking([{ state: "pending" }, { state: "skipped" }, { state: "pending" }])).toBe("モデルに2件の質問をします。");
  });

  it("counts the answers by stage", () => {
    const result = { ask: "a", speech: "", code: null, speechMs: 500, ms: 1000, input: 1000, cachedInput: 900, usd: 0.01 };
    const text = table([
      { ...result, stage: "find", memory: true, ok: true, tools: ["search_memory"] },
      { ...result, stage: "find", memory: true, ok: false, tools: [] },
      { ...result, stage: "find", memory: false, ok: false, tools: [] },
      { ...result, stage: "chat", memory: false, ok: true, tools: [] },
    ]);
    expect(text).toContain("| 要るときに思い出そうとする | 1/2（50%） |  |");
    expect(text).toContain("| 見つけた記憶で答える | 1/2（50%） | 0/1（0%） |");
    expect(text).toContain("| 要らないときに思い出そうとしない | 1/1（100%） |  |");
    expect(text).toContain("話し始めまでの時間は、中央値0.5秒、90%点0.5秒");
    expect(text).toContain("返事の終わりまでの時間は、中央値1.0秒、90%点1.0秒");
    expect(text).toContain("入力のトークンのうち、90%がキャッシュから読まれました。");
    expect(text).toContain("費用は合計0.04ドル");
  });
});
