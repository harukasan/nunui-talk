import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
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
    expect(detail.reviews).toEqual([{ n: 1, at: 5, usd: 0.05, applied: false, review }]);
    expect((await get("/dashboard/skills/coding-jobs?id=none")).status).toBe(404);
  });

  it("stops a job that is not over, from the page only", async () => {
    expect((await stop("j1", {})).status).toBe(400);
    expect(await (await stop("j1")).json()).toEqual({ stopped: true });
    expect(await env.DB.prepare("SELECT state FROM skill_coding_jobs WHERE id = 'j1'").first()).toEqual({ state: "stopped" });
    expect((await stop("j1")).status).toBe(409);
    expect((await stop("j2")).status).toBe(409);
  });
});
