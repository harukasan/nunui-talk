import { env } from "cloudflare:test";
import OpenAI from "openai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "../src/deps";
import { handle } from "../src/index";
import { askModel } from "../src/jobs/skill-coding/agent";
import type { SkillCodingDeps } from "../src/jobs/skill-coding/agent";
import { openAISkillCoding } from "../src/clients/openai/skill-coding";
import { askTraced } from "../src/clients/openai/traced";
import { keepTrace, promptText, TRACE_DAYS, type Trace, tracesOf } from "../src/models/skill-coding-job/traces";
import { streamOf } from "./sources";
import "./tables";

const JOB = { id: "job-t", name: "ひかる", request: "3回赤く光る" };
const DAY = 24 * 60 * 60_000;
const TRACE: Trace = {
  model: "gpt-6.1-sol",
  effort: "medium",
  prompt: JSON.stringify({ instructions: "わざをつくります", tools: [{ type: "web_search" }] }),
  input: "3回赤く光る",
  thinking: "**点滅の速さ**\n\n1秒に1回にする",
  said: "書きます",
  searches: [{ type: "search", queries: ["点滅 安全"] }],
  tokens: { input: 1000, cached: 800, output: 200, reasoning: 150 },
  ms: 4000,
};
const RESPONSE = {
  id: "resp_1",
  object: "response",
  status: "completed",
  output: [
    { type: "reasoning", id: "rs_1", summary: [{ type: "summary_text", text: "速さを決める" }, { type: "summary_text", text: "書く" }] },
    { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", queries: ["点滅 安全"] } },
    { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "書きます", annotations: [] }] },
    { type: "function_call", id: "fc_1", call_id: "call_1", name: "list_files", arguments: "{}" },
  ],
  usage: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200, input_tokens_details: { cached_tokens: 800 }, output_tokens_details: { reasoning_tokens: 150 } },
};

const count = (table: string) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n");

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM skill_coding_jobs"),
    env.DB.prepare("DELETE FROM skill_coding_prompts"),
    env.DB.prepare("INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at) VALUES (?, 'nunui-1', 'create', 'running', ?, ?, 0)").bind(
      JOB.id,
      JOB.name,
      JOB.request,
    ),
  ]);
});

describe("the traces of a coding job", () => {
  it("keeps a turn of the LLM on OpenAI, and leaves the trace out of the response", async () => {
    const client = new OpenAI({ apiKey: "test-key", maxRetries: 0, fetch: async () => streamOf(RESPONSE) });
    const deps = { db: env.DB, model: openAISkillCoding(client, "gpt-6.1-sol", "medium"), now: () => 5 } as unknown as SkillCodingDeps;
    const asked = await askModel(JOB, 1, deps);
    expect(asked).toEqual({ response: { id: "resp_1", calls: [{ id: "call_1", name: "list_files", arguments: "{}" }], searches: 1, usd: expect.any(Number) } });
    expect(await tracesOf(env.DB, JOB.id)).toEqual([
      {
        role: "agent",
        n: 1,
        model: "gpt-6.1-sol",
        effort: "medium",
        promptId: expect.stringMatching(/^[0-9a-f]{64}$/),
        thinking: "速さを決める\n\n書く",
        said: "書きます",
        searches: [{ type: "search", queries: ["点滅 安全"] }],
        tokens: TRACE.tokens,
        ms: expect.any(Number),
      },
    ]);
    const text = await promptText(env.DB, JOB.id, "agent", 1);
    expect(text).toContain(JOB.request);
    expect(text).toContain('"name": "submit"');
  });

  it("keeps the same prompt once, and the last answer of a turn asked again", async () => {
    await keepTrace(env.DB, JOB.id, "agent", 1, TRACE, 1);
    await keepTrace(env.DB, JOB.id, "agent", 1, { ...TRACE, said: "書き直します" }, 2);
    await keepTrace(env.DB, JOB.id, "reviewer", 1, TRACE, 3);
    expect(await count("skill_coding_prompts")).toBe(1);
    expect((await tracesOf(env.DB, JOB.id)).map((t) => [t.role, t.n, t.said])).toEqual([
      ["agent", 1, "書き直します"],
      ["reviewer", 1, "書きます"],
    ]);
  });

  it("deletes the old traces, and the prompts that no trace has any more", async () => {
    await keepTrace(env.DB, JOB.id, "agent", 1, { ...TRACE, prompt: '{"instructions":"前の指示","tools":[]}' }, 0);
    await keepTrace(env.DB, JOB.id, "agent", 2, TRACE, TRACE_DAYS * DAY);
    expect(await count("skill_coding_job_traces")).toBe(2);
    await keepTrace(env.DB, JOB.id, "agent", 3, TRACE, TRACE_DAYS * DAY + 1);
    expect((await tracesOf(env.DB, JOB.id)).map((t) => t.n)).toEqual([2, 3]);
    expect(await count("skill_coding_prompts")).toBe(1);
  });

  it("does not fail the job when a trace cannot be kept", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await keepTrace(env.DB, "no-such-job", "agent", 1, TRACE, 1);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ traceNotKept: expect.any(String) }));
    expect(await count("skill_coding_job_traces")).toBe(0);
    warn.mockRestore();
  });

  it("cuts a long text, so that it fits in a row of D1", async () => {
    await keepTrace(env.DB, JOB.id, "agent", 1, { ...TRACE, thinking: "あ".repeat(400_001) }, 1);
    const [trace] = await tracesOf(env.DB, JOB.id);
    expect(trace.thinking).toMatch(/あ…（400001文字）$/);
  });
});

// The last of the file: from the first refusal on, the module asks without the
// summary.
describe("the summary of the reasoning", () => {
  it("is asked for, but not when OpenAI refuses it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const asked: unknown[] = [];
    let refuse: object | null = { message: "The model does not exist", param: "model" };
    const client = new OpenAI({
      apiKey: "test-key",
      maxRetries: 0,
      fetch: async (_url, init) => {
        const { reasoning } = JSON.parse(init!.body as string) as { reasoning?: { summary?: string } };
        asked.push(reasoning);
        return refuse && reasoning?.summary ? Response.json({ error: refuse }, { status: 400 }) : Response.json({ ...RESPONSE, output: [] });
      },
    });
    const ask = () => askTraced(client, { model: "gpt-6.1-sol", input: "光る" }, "medium", "光る");
    // Another mistake in the request is not hidden.
    await expect(ask()).rejects.toThrow("The model does not exist");
    expect(asked).toEqual([{ effort: "medium", summary: "auto" }]);

    refuse = { message: "Your organization must be verified to generate reasoning summaries.", param: "reasoning.summary" };
    expect((await ask()).trace.thinking).toBeNull();
    await ask();
    expect(asked.slice(1)).toEqual([{ effort: "medium", summary: "auto" }, { effort: "medium" }, { effort: "medium" }]);
    warn.mockRestore();
  });
});

describe("the traces on the skills page", () => {
  const get = (path: string) => handle(new Request(`http://nui.test${path}`), env, {} as Deps);

  it("shows them with the job, and the prompt as text", async () => {
    await keepTrace(env.DB, JOB.id, "agent", 1, { ...TRACE, thinking: "**点滅** <script>x</script>" }, 1);
    const { traces } = (await (await get(`/dashboard/skills/coding-jobs?id=${JOB.id}`)).json()) as { traces: { thinkingHtml: string }[] };
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({ role: "agent", n: 1, tokens: TRACE.tokens, ms: 4000 });
    expect(traces[0].thinkingHtml).toContain("<strong>点滅</strong>");
    expect(traces[0].thinkingHtml).not.toContain("<script>");

    const prompt = await get(`/dashboard/skills/coding-jobs/prompt?id=${JOB.id}&role=agent&n=1`);
    expect(prompt.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await prompt.text()).toContain("わざをつくります");
    expect((await get(`/dashboard/skills/coding-jobs/prompt?id=${JOB.id}&role=reviewer&n=1`)).status).toBe(404);
    expect((await get(`/dashboard/skills/coding-jobs/prompt?id=${JOB.id}&role=owner&n=1`)).status).toBe(400);
  });
});
