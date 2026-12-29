import { env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Deps } from "../src/deps";
import { handle } from "../src/index";
import "./tables";

const BASE = "http://nui.test";
const deps = {} as Deps;
const get = (path: string) => handle(new Request(`${BASE}${path}`), env, deps);
const stop = (id: string, headers: Record<string, string> = { "x-nui-dashboard": "skills" }) =>
  handle(
    new Request(`${BASE}/dashboard/skills/coding-jobs/stop`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ id }),
    }),
    env,
    deps,
  );

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM skill_coding_jobs"),
    env.DB.prepare(
      `INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, turns, usd, created_at, result)
       VALUES ('j1', 'nunui-1', 'create', 'running', 'ひかる', '光る', 1, 0.5, 10, NULL),
              ('j2', 'nunui-1', 'create', 'failed', 'まわる', '回る', 0, 0, 5, '{"kind":"limit","limit":"usd"}')`,
    ),
    env.DB.prepare(
      `INSERT INTO skill_coding_job_turns (skill_coding_job_id, n, response_id, calls, outputs, usd, outcome, simulations, fetches, at, searches)
       VALUES ('j1', 1, 'r1', ?, ?, 0.5, '{"kind":"continue"}', 0, 0, 20, 1)`,
    ).bind(
      JSON.stringify([{ id: "c1", name: "write_file", arguments: JSON.stringify({ path: "skill.rb", content: "x".repeat(3000) }) }]),
      JSON.stringify([{ id: "c1", output: "書きました。" }]),
    ),
    env.DB.prepare("INSERT INTO skill_coding_job_files (skill_coding_job_id, path, content, updated_at) VALUES ('j1', 'skill.rb', 'say(\"あ\")', 20)"),
  ]);
});

describe("the jobs on the skills page", () => {
  it("lists the jobs, newest first", async () => {
    const { skillCodingJobs: jobs } = (await (await get("/dashboard/skills/coding-jobs")).json()) as { skillCodingJobs: Record<string, unknown>[] };
    expect(jobs.map((j) => j.id)).toEqual(["j1", "j2"]);
    expect(jobs[1]).toMatchObject({ name: "まわる", state: "failed", result: { kind: "limit", limit: "usd" } });
  });

  it("shows the turns, with long arguments cut, and the files of a job", async () => {
    // A review that came after the job had ended.
    const review = { verdict: "pass", reasons: ["よい"], checks: {} };
    await env.DB.prepare("INSERT INTO skill_coding_job_reviews (skill_coding_job_id, n, verdict, review, applied, usd, at) VALUES ('j1', 1, 'pass', ?, 0, 0.05, 5)")
      .bind(JSON.stringify(review))
      .run();
    const detail = (await (await get("/dashboard/skills/coding-jobs?id=j1")).json()) as {
      turns: { n: number; searches: number; calls: { name: string; arguments: string; output: string }[] }[];
      files: unknown[];
      reviews: unknown[];
    };
    expect(detail.turns).toHaveLength(1);
    expect(detail.turns[0]).toMatchObject({ n: 1, searches: 1, calls: [{ name: "write_file", output: "書きました。" }] });
    expect(detail.turns[0].calls[0].arguments).toMatch(/…（\d+文字）$/);
    expect(detail.files).toEqual([{ path: "skill.rb", size: 10 }]);
    expect(detail.reviews).toEqual([{ n: 1, at: 5, usd: 0.05, applied: false, verdict: "pass", review, reasonsHtml: expect.stringContaining("よい") }]);
    expect((await get("/dashboard/skills/coding-jobs?id=none")).status).toBe(404);

    // A review with no verdict keeps what the reviewer said.
    await env.DB.prepare("INSERT INTO skill_coding_job_reviews (skill_coding_job_id, n, verdict, review, applied, usd, at) VALUES ('j1', 2, NULL, ?, 1, 0.03, 6)")
      .bind(JSON.stringify({ why: "お手伝いできません" }))
      .run();
    const reviews = ((await (await get("/dashboard/skills/coding-jobs?id=j1")).json()) as { reviews: unknown[] }).reviews;
    expect(reviews[1]).toEqual({ n: 2, at: 6, usd: 0.03, applied: true, verdict: null, review: { why: "お手伝いできません" }, reasonsHtml: "" });
  });

  it("stops a job that is not over, from the page only", async () => {
    expect((await stop("j1", {})).status).toBe(400);
    expect(await (await stop("j1")).json()).toEqual({ stopped: true });
    expect(await env.DB.prepare("SELECT state FROM skill_coding_jobs WHERE id = 'j1'").first()).toEqual({ state: "stopped" });
    expect((await stop("j1")).status).toBe(409);
    expect((await stop("j2")).status).toBe(409);
  });

  it("keeps what the reviewer cost when the job is stopped while the reviewer answers", async () => {
    // The Workflow of a job has the id of the job.
    const id = "j3";
    await env.DB.prepare(
      `INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, turns, usd, created_at, result)
       VALUES (?, 'nunui-1', 'create', 'reviewing', 'ひかる', '光る', 2, 0.2, ?, ?)`,
    )
      .bind(id, Date.now(), JSON.stringify({ kind: "submitted", summary: "光る", seconds: 1, source: 'say("あ")' }))
      .run();
    // The turns cost 0.20.
    await env.DB.prepare(
      `INSERT INTO skill_coding_job_turns (skill_coding_job_id, n, response_id, calls, outputs, usd, outcome, simulations, fetches, at, searches)
       VALUES (?, 1, 'r1', '[]', '[]', 0.2, '{"kind":"continue"}', 0, 0, 20, 0)`,
    )
      .bind(id)
      .run();
    const checks = { matches_request: true, speech_ok: true, light_sound_ok: true, ends: true, server_calls_ok: true, summary_matches: true };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith("https://api.openai.com/")) throw new Error(`unexpected fetch of ${url}`);
      // The owner stops the job on the page while the reviewer answers.
      if ((await stop(id)).status !== 200) throw new Error("the job was not stopped");
      // 10k input tokens at $2 per 1M and 1k output tokens at $10 per 1M: 0.03.
      return Response.json({
        id: "resp_r",
        object: "response",
        created_at: 0,
        status: "completed",
        model: "gpt-6.1-sol",
        output: [
          {
            type: "message",
            id: "msg_1",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: JSON.stringify({ verdict: "pass", reasons: ["よい"], checks }), annotations: [] }],
          },
        ],
        usage: {
          input_tokens: 10_000,
          output_tokens: 1_000,
          total_tokens: 11_000,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      });
    });
    onTestFinished(() => fetchSpy.mockRestore());
    const instance = await introspectWorkflowInstance(env.SKILL_CODING_JOB_WORKFLOW, id);
    onTestFinished(() => instance.dispose());
    await instance.modify(async (m) => {
      await m.mockStepResult({ name: "begin" }, { id, name: "ひかる", request: "光る" });
      await m.mockStepResult({ name: "model-1" }, { response: null });
      await m.mockStepResult({ name: "turn-1" }, "review");
    });
    await env.SKILL_CODING_JOB_WORKFLOW.create({ id, params: { skillCodingJobId: id } });

    // The Workflow runs on to keep the review, and ends by itself.
    await expect(instance.waitForStepResult({ name: "review-1" })).resolves.toBe("ended");
    await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
    const job = await env.DB.prepare("SELECT state, skill_id, usd FROM skill_coding_jobs WHERE id = ?").bind(id).first<{ state: string; skill_id: number | null; usd: number }>();
    expect(job).toMatchObject({ state: "stopped", skill_id: null });
    expect(job?.usd).toBeCloseTo(0.23);
    const reviews = await env.DB.prepare("SELECT verdict, applied, usd FROM skill_coding_job_reviews WHERE skill_coding_job_id = ?").bind(id).all<{ usd: number }>();
    expect(reviews.results).toEqual([{ verdict: "pass", applied: 0, usd: expect.closeTo(0.03) }]);
    expect(await env.DB.prepare("SELECT 1 FROM skills WHERE nui_id = 'nunui-1' AND name = 'ひかる'").first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM skill_coding_job_notices WHERE skill_coding_job_id = ?").bind(id).first()).toBeNull();
  });

  it.each([
    ["coding agent", "running", "model-1"],
    ["reviewer", "reviewing", "reviewer-1"],
  ])("asks the %s no more once the job was stopped, though the request failed", async (_who, state, step) => {
    const id = `stopped-${state}`;
    await env.DB.prepare(
      `INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at, result)
       VALUES (?, 'nunui-1', 'create', ?, 'ひかる', '光る', ?, ?)`,
    )
      .bind(id, state, Date.now(), state === "reviewing" ? JSON.stringify({ kind: "submitted", summary: "光る", seconds: 1, source: 'say("あ")' }) : null)
      .run();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      await stop(id);
      // OpenAI asks to try again soon.
      return Response.json({ error: { message: "slow down" } }, { status: 429, headers: { "retry-after-ms": "10" } });
    });
    onTestFinished(() => fetchSpy.mockRestore());
    const instance = await introspectWorkflowInstance(env.SKILL_CODING_JOB_WORKFLOW, id);
    onTestFinished(() => instance.dispose());
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepResult({ name: "begin" }, { id, name: "ひかる", request: "光る" });
      if (state === "reviewing") {
        await m.mockStepResult({ name: "model-1" }, { response: null });
        await m.mockStepResult({ name: "turn-1" }, "review");
      }
    });
    await env.SKILL_CODING_JOB_WORKFLOW.create({ id, params: { skillCodingJobId: id } });

    // The step tries again, finds the job stopped, and the Workflow ends.
    await expect(instance.waitForStepResult({ name: step })).resolves.toEqual({ ended: true });
    await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await env.DB.prepare("SELECT state, usd FROM skill_coding_jobs WHERE id = ?").bind(id).first()).toEqual({ state: "stopped", usd: 0 });
  });
});
