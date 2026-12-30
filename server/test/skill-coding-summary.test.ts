import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import type { Deps } from "../src/deps";
import { handle } from "../src/index";
import type { JobSummary, PromptSummary } from "../src/models/skill-coding-job/summary";
import { keepTrace, type Trace } from "../src/models/skill-coding-job/traces";
import { NuiSkills } from "../src/models/skills/nui-skills";
import "./tables";

const read = async () => (await (await handle(new Request("http://nui.test/dashboard/admin/skill-coding"), env, {} as Deps)).json()) as { prompts: PromptSummary[]; jobs: JobSummary[] };

const job = (id: string, state: string, at: number, ended: number | null, result: object | null = null) =>
  env.DB.prepare(
    "INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, turns, usd, created_at, ended_at, result) VALUES (?, 'nunui-s', 'create', ?, 'ひかる', '光る', 4, 0.2, ?, ?, ?)",
  )
    .bind(id, state, at, ended, result && JSON.stringify(result))
    .run();

const trace = (prompt: string): Trace => ({
  model: "gpt-6.1-sol",
  effort: "medium",
  prompt,
  input: null,
  thinking: null,
  said: null,
  searches: [],
  tokens: { input: 1000, cached: 600, output: 100, reasoning: 50 },
  ms: 1000,
});

const NO_RUNS = { done: 0, error: 0, timeout: 0, stopped: 0 };

beforeEach(async () => {
  await env.DB.batch(["skill_coding_jobs", "skill_coding_prompts", "skills"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

it("is empty without jobs", async () => {
  expect(await read()).toEqual({ prompts: [], jobs: [] });
});

it("puts the jobs of the same prompt together, with how their skills went on the nui", async () => {
  const skill = await new NuiSkills(env.DB, "nunui-s").save({ name: "ひかる", summary: "光る", source: "a = 1", seconds: 1 });
  // A newer version, which another job did not make.
  await new NuiSkills(env.DB, "nunui-s").save({ name: "ひかる", summary: "光る", source: "a = 2", seconds: 1 });
  const saved = { kind: "saved", skillId: skill.id, version: 1, state: "trial" };
  await job("old", "failed", 100, 1100, { kind: "limit", limit: "usd" });
  await job("a1", "done", 200, 2200, saved);
  await job("a2", "failed", 300, 4300, { kind: "limit", limit: "usd" });
  await job("b1", "running", 400, null);
  for (const id of ["a1", "a2"]) await keepTrace(env.DB, id, "agent", 1, trace("A"), 1);
  // The tools of a later turn are not those of the first when the searches are used up.
  await keepTrace(env.DB, "a1", "agent", 2, trace("A without the search"), 1);
  await keepTrace(env.DB, "a1", "reviewer", 1, trace("R"), 1);
  await keepTrace(env.DB, "b1", "agent", 1, trace("B"), 1);
  const review = env.DB.prepare("INSERT INTO skill_coding_job_reviews (skill_coding_job_id, n, verdict, review, applied, usd, at) VALUES ('a1', ?, ?, '{}', 1, 0, 0)");
  const run = env.DB.prepare("INSERT INTO skill_runs (version_id, result, ms, at) VALUES (?, ?, 1, 1)");
  const newer = (await new NuiSkills(env.DB, "nunui-s").find("ひかる"))!.version.id;
  await env.DB.batch([review.bind(1, "fix"), review.bind(2, "pass"), run.bind(skill.version.id, "done"), run.bind(skill.version.id, "done"), run.bind(skill.version.id, "error"), run.bind(newer, "timeout")]);

  const { prompts, jobs } = await read();
  expect(jobs.map((j) => j.id)).toEqual(["b1", "a2", "a1", "old"]);
  expect(jobs[2]).toMatchObject({ fixes: 1, tokens: { input: 3000, cached: 1800, output: 300, reasoning: 150 }, runs: { ...NO_RUNS, done: 2, error: 1 } });
  expect(jobs[3]).toMatchObject({ tokens: null, promptId: null, runs: NO_RUNS });
  // Without the job that goes on.
  expect(prompts).toEqual([
    {
      promptId: jobs[2].promptId,
      model: "gpt-6.1-sol",
      jobId: "a2",
      since: 200,
      jobs: 2,
      done: 1,
      passedAtOnce: 0,
      ms: 3000,
      turns: 4,
      usd: 0.2,
      runs: { ...NO_RUNS, done: 2, error: 1 },
    },
    expect.objectContaining({ promptId: null, model: null, jobId: "old", jobs: 1, done: 0 }),
  ]);
});
