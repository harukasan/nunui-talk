import { env, introspectWorkflowInstance } from "cloudflare:test";
import OpenAI from "openai";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SkillCodingModel } from "../src/jobs/skill-coding/agent";
import { skillCodingJobModelStep, skillCodingJobStep, skillCodingJobTurnStep, limitsOf } from "../src/jobs/skill-coding/steps";
import { SkillCodingJob } from "../src/models/skill-coding-job/job";
import { SkillProposal } from "../src/models/skills/proposal";
import { storedSkillProposals } from "../src/models/skills/proposal-store";
import { openAISkillCoding } from "../src/clients/openai/skill-coding";
import { checkSyntax } from "../src/picoruby/syntax";
import { noGitHub, streamOf } from "./sources";
import "./tables";
import { type Doing, type Limits, type ModelTurn, STUCK_SKILL_CODING_JOB_MS, STUCK_SKILL_CODING_JOB_RESULT } from "../src/models/skill-coding-job/values";

const JOB = { id: "job-1", name: "ひかる", request: "3回赤く光る" };
const LIMITS: Limits = { turns: 3, usd: 0.05, minutes: 15 };
const SOURCE = 'say("おわったよ。")';

const skillCodingJobRow = () => env.DB.prepare("SELECT state, result, ended_at FROM skill_coding_jobs WHERE id = ?").bind(JOB.id).first();

async function addSkillCodingJob(state = "queued", createdAt = 0) {
  await env.DB.prepare(
    "INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at) VALUES (?, 'nunui-1', 'create', ?, ?, ?, ?)",
  )
    .bind(JOB.id, state, JOB.name, JOB.request, createdAt)
    .run();
}

// A model that writes skill.rb and then submits it, or calls nothing.
function modelOf(...turns: { name: string; arguments: object }[][]): SkillCodingModel {
  let n = 0;
  return {
    turn: vi.fn(async () => {
      const calls = turns[n] ?? [];
      n += 1;
      return {
        id: `r${n}`,
        calls: calls.map((c, i) => ({ id: `c${i}`, name: c.name, arguments: JSON.stringify(c.arguments) })),
        searches: 0,
        usd: 0.02,
      } satisfies ModelTurn;
    }),
  };
}

const depsOf = (model: SkillCodingModel, now = () => 0) => ({
  db: env.DB,
  model,
  checkSyntax,
  simulate: vi.fn(async () => ({ ok: true, ms: 0, events: [] })),
  fetchPage: vi.fn(async () => ""),
  github: noGitHub,
  now,
});

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM skill_coding_jobs"), env.DB.prepare("DELETE FROM skill_proposals")]);
});

describe("a job", () => {
  it("begins once, and not after it was stopped", async () => {
    await addSkillCodingJob();
    const job = new SkillCodingJob(env.DB, JOB.id);
    expect(await job.running()).toBeNull();
    expect(await job.begin()).toBe(true);
    expect(await job.running()).toEqual({ ...JOB, remakes: false });
    // The step that runs again does not begin it twice, and gets the same job.
    expect(await job.begin()).toBe(false);
    expect(await job.running()).toEqual({ ...JOB, remakes: false });
    await env.DB.prepare("UPDATE skill_coding_jobs SET state = 'stopped'").run();
    expect(await job.begin()).toBe(false);
    expect(await job.running()).toBeNull();
    expect(await new SkillCodingJob(env.DB, "no-job").begin()).toBe(false);
  });

  it("fails only while it is queued", async () => {
    await addSkillCodingJob();
    const job = new SkillCodingJob(env.DB, JOB.id);
    expect(await job.failIfQueued("workflow down", 5)).toBe(true);
    expect(await skillCodingJobRow()).toEqual({ state: "failed", result: JSON.stringify({ kind: "error", error: "workflow down" }), ended_at: 5 });
    expect(await job.begin()).toBe(false);

    await env.DB.prepare("UPDATE skill_coding_jobs SET state = 'queued', result = NULL, ended_at = NULL").run();
    expect(await job.begin()).toBe(true);
    expect(await job.failIfQueued("lost answer", 6)).toBe(false);
    expect(await skillCodingJobRow()).toMatchObject({ state: "running", ended_at: null });
  });

  it("does not go on from a job that ended as stuck when the nui accepted another proposal", async () => {
    for (const state of ["queued", "running"]) {
      await env.DB.batch([env.DB.prepare("DELETE FROM skill_coding_jobs"), env.DB.prepare("DELETE FROM skill_proposals")]);
      await addSkillCodingJob(state);
      const at = STUCK_SKILL_CODING_JOB_MS + 1;
      const proposals = storedSkillProposals(env.DB, () => at, async () => {});
      const proposal = SkillProposal.create({ name: "うたう", summary: "うたう", request: "うたう" });
      if ("problems" in proposal) throw new Error("problems");
      const proposed = await proposals.propose("nunui-1", proposal);
      if (!("id" in proposed)) throw new Error("busy");
      expect(await proposals.accept("nunui-1", proposed.id)).toMatchObject({ accepted: true });
      const stuck = { state: "failed", result: JSON.stringify({ kind: "stuck" }), ended_at: at };
      expect(await skillCodingJobRow()).toEqual(stuck);
      // The Workflow of the stuck job, when it goes on, neither begins it nor
      // runs a turn, and an end that comes late does not change it.
      const model = modelOf([{ name: "write_file", arguments: { path: "skill.rb", content: SOURCE } }]);
      expect(await new SkillCodingJob(env.DB, JOB.id).begin()).toBe(false);
      expect(await skillCodingJobStep(JOB, 1, depsOf(model), LIMITS)).toBe("ended");
      expect(model.turn).not.toHaveBeenCalled();
      await new SkillCodingJob(env.DB, JOB.id).end({ kind: "error", error: "late" }, at + 1);
      expect(await skillCodingJobRow()).toEqual(stuck);
    }
  });

  it("goes on until a turn submits the skill, and then waits for the review", async () => {
    await addSkillCodingJob("running");
    const model = modelOf(
      [
        { name: "write_file", arguments: { path: "skill.rb", content: SOURCE } },
        { name: "write_file", arguments: { path: "scenarios/basic.json", content: "{}" } },
      ],
      [{ name: "submit", arguments: { summary: "おわったよと言う", seconds: 3 } }],
    );
    expect(await skillCodingJobStep(JOB, 1, depsOf(model), LIMITS)).toBe("go_on");
    expect(await skillCodingJobStep(JOB, 2, depsOf(model, () => 5000), LIMITS)).toBe("review");
    const row = await skillCodingJobRow();
    expect(row).toMatchObject({ state: "reviewing", ended_at: null });
    expect(JSON.parse(row!.result as string)).toEqual({ kind: "submitted", summary: "おわったよと言う", seconds: 3, source: SOURCE, args: [] });
    // The step that runs again goes on to the review, and runs nothing.
    expect(await skillCodingJobStep(JOB, 2, depsOf(model), LIMITS)).toBe("review");
    expect(model.turn).toHaveBeenCalledTimes(2);
  });

  it("ends when a part is missing", async () => {
    await addSkillCodingJob("running");
    const model = modelOf([{ name: "needs_part", arguments: { name: "音の大きさ", why: "手拍子" } }]);
    expect(await skillCodingJobStep(JOB, 1, depsOf(model, () => 7000), LIMITS)).toBe("ended");
    expect(await skillCodingJobRow()).toMatchObject({ state: "needs_part", ended_at: 7000 });
  });

  it("stops at the limits of turns, cost and time", async () => {
    await addSkillCodingJob("running");
    const model = modelOf();
    for (const n of [1, 2]) expect(await skillCodingJobStep(JOB, n, depsOf(model), LIMITS)).toBe("go_on");
    // 0.04 dollars so far, under 0.05.
    expect(await skillCodingJobStep(JOB, 3, depsOf(model), LIMITS)).toBe("go_on");
    expect(await skillCodingJobStep(JOB, 4, depsOf(model, () => 9000), LIMITS)).toBe("ended");
    expect(await skillCodingJobRow()).toEqual({ state: "failed", result: JSON.stringify({ kind: "limit", limit: "turns" }), ended_at: 9000 });

    await env.DB.prepare("DELETE FROM skill_coding_jobs").run();
    await addSkillCodingJob("running");
    await skillCodingJobStep(JOB, 1, depsOf(model), { ...LIMITS, usd: 0.02 });
    expect(await skillCodingJobStep(JOB, 2, depsOf(model), { ...LIMITS, usd: 0.02 })).toBe("ended");
    expect(await skillCodingJobRow()).toMatchObject({ result: JSON.stringify({ kind: "limit", limit: "usd" }) });

    await env.DB.prepare("DELETE FROM skill_coding_jobs").run();
    await addSkillCodingJob("running");
    expect(await skillCodingJobStep(JOB, 1, depsOf(model, () => 15 * 60_000 + 1), LIMITS)).toBe("ended");
    expect(await skillCodingJobRow()).toMatchObject({ result: JSON.stringify({ kind: "limit", limit: "minutes" }) });
  });

  it("does not run a turn of a job that was stopped", async () => {
    await addSkillCodingJob("stopped");
    const model = modelOf();
    expect(await skillCodingJobStep(JOB, 1, depsOf(model), LIMITS)).toBe("ended");
    expect(model.turn).not.toHaveBeenCalled();
  });

  it("ends only a queued or running job", async () => {
    await addSkillCodingJob("stopped");
    await new SkillCodingJob(env.DB, JOB.id).end({ kind: "error", error: "x" }, 1);
    expect(await skillCodingJobRow()).toMatchObject({ state: "stopped", result: null });
  });

  it("reads its limits from the vars", () => {
    expect(limitsOf({ SKILL_CODING_JOB_MAX_TURNS: "40", SKILL_CODING_JOB_MAX_USD: "1.00", SKILL_CODING_JOB_MAX_MINUTES: "15" })).toEqual({ turns: 40, usd: 1, minutes: 15 });
    expect(limitsOf({ SKILL_CODING_JOB_MAX_TURNS: "", SKILL_CODING_JOB_MAX_USD: "x", SKILL_CODING_JOB_MAX_MINUTES: "-1" })).toEqual({ turns: 40, usd: 1, minutes: 15 });
  });
});

// D1 that fails the first batch, which keeps the turn.
function batchFailingOnce(): D1Database {
  let fail = true;
  return new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch") {
        return (statements: D1PreparedStatement[]) => {
          if (fail) {
            fail = false;
            return Promise.reject(new Error("D1 is down"));
          }
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("the two steps of a turn", () => {
  it("ask the LLM once when the turn failed to be kept, and use what it searched and cost once", async () => {
    await addSkillCodingJob("running");
    const model = modelOf([{ name: "write_file", arguments: { path: "skill.rb", content: SOURCE } }]);
    const asked = await skillCodingJobModelStep(JOB, 1, depsOf(model), LIMITS);
    if ("ended" in asked) throw new Error("ended");
    const db = batchFailingOnce();
    await expect(skillCodingJobTurnStep(JOB, 1, asked.response, { ...depsOf(model), db })).rejects.toThrow("D1 is down");
    // The step runs again with the response that the first step kept.
    expect(await skillCodingJobTurnStep(JOB, 1, asked.response, { ...depsOf(model), db })).toBe("go_on");
    expect(model.turn).toHaveBeenCalledTimes(1);
    expect(await env.DB.prepare("SELECT turns, usd FROM skill_coding_jobs WHERE id = ?").bind(JOB.id).first()).toEqual({ turns: 1, usd: 0.02 });
    // The model step of the kept turn does not ask again either.
    expect(await skillCodingJobModelStep(JOB, 1, depsOf(model), LIMITS)).toEqual({ response: null });
    expect(await skillCodingJobTurnStep(JOB, 1, null, depsOf(model))).toBe("go_on");
    expect(model.turn).toHaveBeenCalledTimes(1);
  });

  it("does not send the requests of a turn again when the turn failed to be kept", async () => {
    await addSkillCodingJob("running");
    const model = modelOf([
      { name: "write_file", arguments: { path: "skill.rb", content: SOURCE } },
      { name: "write_file", arguments: { path: "scenarios/a.json", content: "{}" } },
      ...Array.from({ length: 20 }, () => ({ name: "fetch_page", arguments: { url: "https://example.com/" } })),
      ...Array.from({ length: 20 }, () => ({ name: "simulate", arguments: { scenario: "scenarios/a.json" } })),
    ]);
    const asked = await skillCodingJobModelStep(JOB, 1, depsOf(model), LIMITS);
    if ("ended" in asked) throw new Error("ended");
    const deps = { ...depsOf(model), db: batchFailingOnce() };
    await expect(skillCodingJobTurnStep(JOB, 1, asked.response, deps)).rejects.toThrow("D1 is down");
    expect(await skillCodingJobTurnStep(JOB, 1, asked.response, deps)).toBe("go_on");
    expect(deps.fetchPage).toHaveBeenCalledTimes(20);
    expect(deps.simulate).toHaveBeenCalledTimes(20);
    const row = await env.DB.prepare("SELECT outputs, simulations, fetches FROM skill_coding_job_turns WHERE skill_coding_job_id = ? AND n = 1").bind(JOB.id).first<{ outputs: string; simulations: number; fetches: number }>();
    expect(row).toMatchObject({ simulations: 20, fetches: 20 });
    expect(JSON.parse(row!.outputs)).toHaveLength(42);
    // What the calls returned is no longer kept once the turn is.
    expect(await env.DB.prepare("SELECT count(*) AS n FROM skill_coding_job_calls").first("n")).toBe(0);
    expect(model.turn).toHaveBeenCalledTimes(1);
  });

  it("runs no call after the kept ones when the job ended before the turn runs again", async () => {
    await addSkillCodingJob("running");
    const model = modelOf([
      { name: "fetch_page", arguments: { url: "https://example.com/" } },
      { name: "write_file", arguments: { path: "skill.rb", content: SOURCE } },
    ]);
    const asked = await skillCodingJobModelStep(JOB, 1, depsOf(model), LIMITS);
    if ("ended" in asked) throw new Error("ended");
    const deps = { ...depsOf(model), db: batchFailingOnce() };
    await expect(skillCodingJobTurnStep(JOB, 1, asked.response, deps)).rejects.toThrow("D1 is down");
    await env.DB.prepare("UPDATE skill_coding_jobs SET state = 'stopped', ended_at = 1 WHERE id = ?").bind(JOB.id).run();
    expect(await skillCodingJobTurnStep(JOB, 1, asked.response, deps)).toBe("go_on");
    expect(deps.fetchPage).toHaveBeenCalledTimes(1);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM skill_coding_job_files WHERE skill_coding_job_id = ?").bind(JOB.id).first("n")).toBe(0);
    const row = await env.DB.prepare("SELECT outputs, fetches FROM skill_coding_job_turns WHERE skill_coding_job_id = ? AND n = 1").bind(JOB.id).first<{ outputs: string; fetches: number }>();
    // The page that was fetched is kept and counted.
    expect(row!.fetches).toBe(1);
    expect(JSON.parse(row!.outputs)[1].output).toBe("コーディングジョブが終わったので、このツールは実行しませんでした。");
  });
});

describe("a job that ends during a turn", () => {
  const SKILL = { name: "write_file", arguments: { path: "skill.rb", content: SOURCE } };
  const SCENARIO = { name: "write_file", arguments: { path: "scenarios/a.json", content: "{}" } };
  const SIMULATE = { name: "simulate", arguments: { scenario: "scenarios/a.json" } };
  const FETCH = { name: "fetch_page", arguments: { url: "https://example.com/" } };
  const turnRow = () => env.DB.prepare("SELECT outputs, usd, simulations, fetches FROM skill_coding_job_turns WHERE skill_coding_job_id = ? AND n = 1").bind(JOB.id).first<{ outputs: string; usd: number; simulations: number; fetches: number }>();
  const stop = () => env.DB.prepare("UPDATE skill_coding_jobs SET state = 'stopped', ended_at = 1 WHERE id = ?").bind(JOB.id).run();

  it("starts no request after the stop, and keeps what the LLM cost", async () => {
    await addSkillCodingJob("running");
    const model = modelOf([SKILL, SCENARIO, SIMULATE, FETCH, SIMULATE]);
    const deps = depsOf(model);
    // Stopped while the simulator runs.
    deps.simulate.mockImplementationOnce(async () => {
      await stop();
      return { ok: true, ms: 0, events: [] };
    });
    expect(await skillCodingJobStep(JOB, 1, deps, LIMITS)).toBe("go_on");
    expect(deps.simulate).toHaveBeenCalledTimes(1);
    expect(deps.fetchPage).not.toHaveBeenCalled();
    const row = await turnRow();
    expect(JSON.parse(row!.outputs).slice(3).map((o: { output: string }) => o.output)).toEqual([
      "コーディングジョブが終わったので、このツールは実行しませんでした。",
      "コーディングジョブが終わったので、このツールは実行しませんでした。",
    ]);
    expect(row).toMatchObject({ usd: 0.02, simulations: 1, fetches: 0 });
    expect(await env.DB.prepare("SELECT state, usd FROM skill_coding_jobs WHERE id = ?").bind(JOB.id).first()).toEqual({ state: "stopped", usd: 0.02 });
    // The next turn does not ask the LLM.
    expect(await skillCodingJobStep(JOB, 2, deps, LIMITS)).toBe("ended");
    expect(model.turn).toHaveBeenCalledTimes(1);
  });

  it("runs no tool of the response that came after the job ended as stuck", async () => {
    await addSkillCodingJob("running");
    const model = modelOf([SKILL, SCENARIO, SIMULATE]);
    const deps = depsOf(model);
    const asked = await skillCodingJobModelStep(JOB, 1, deps, LIMITS);
    if ("ended" in asked) throw new Error("ended");
    // The nui accepted another proposal, which took this job as stuck.
    await env.DB.prepare("UPDATE skill_coding_jobs SET state = 'failed', result = ?, ended_at = 1 WHERE id = ?").bind(JSON.stringify(STUCK_SKILL_CODING_JOB_RESULT), JOB.id).run();
    expect(await skillCodingJobTurnStep(JOB, 1, asked.response, deps)).toBe("go_on");
    expect(deps.simulate).not.toHaveBeenCalled();
    expect(await env.DB.prepare("SELECT count(*) AS n FROM skill_coding_job_files WHERE skill_coding_job_id = ?").bind(JOB.id).first("n")).toBe(0);
    expect(await turnRow()).toMatchObject({ usd: 0.02, simulations: 0 });
    expect(await skillCodingJobStep(JOB, 2, deps, LIMITS)).toBe("ended");
    expect(model.turn).toHaveBeenCalledTimes(1);
  });
});

describe("asking the LLM for a turn", () => {
  it("sends nothing once the job was stopped while the request was prepared", async () => {
    await addSkillCodingJob("running");
    // Stopped just before the last read for the request returns.
    let stopped = false;
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key !== "prepare") {
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!sql.includes("SUM(searches)")) return statement;
          return {
            bind: (...values: unknown[]) => ({
              first: async () => {
                const row = await statement.bind(...values).first();
                await target.prepare("UPDATE skill_coding_jobs SET state = 'stopped', ended_at = 1 WHERE id = ?").bind(JOB.id).run();
                stopped = true;
                return row;
              },
            }),
          };
        };
      },
    });
    const model = modelOf([]);
    expect(await skillCodingJobModelStep(JOB, 1, { ...depsOf(model), db }, LIMITS)).toEqual({ ended: true });
    expect(stopped).toBe(true);
    expect(model.turn).not.toHaveBeenCalled();
    expect(await skillCodingJobRow()).toEqual({ state: "stopped", result: null, ended_at: 1 });
  });
});

describe("the Workflow of a job", () => {
  it("runs a step for each turn and each review until the job ends", async () => {
    await addSkillCodingJob("running");
    const instance = await introspectWorkflowInstance(env.SKILL_CODING_JOB_WORKFLOW, "wf-1");
    onTestFinished(() => instance.dispose());
    await instance.modify(async (m) => {
      await m.mockStepResult({ name: "begin" }, JOB);
      await m.mockStepResult({ name: "model-1" }, { response: null });
      await m.mockStepResult({ name: "turn-1" }, "review");
      await m.mockStepResult({ name: "reviewer-1" }, { asked: null });
      await m.mockStepResult({ name: "review-1" }, "go_on");
      await m.mockStepResult({ name: "model-2" }, { response: null });
      await m.mockStepResult({ name: "turn-2" }, "go_on");
      await m.mockStepResult({ name: "model-3" }, { response: null });
      await m.mockStepResult({ name: "turn-3" }, "review");
      await m.mockStepResult({ name: "reviewer-2" }, { asked: null });
      await m.mockStepResult({ name: "review-2" }, "ended");
    });
    await env.SKILL_CODING_JOB_WORKFLOW.create({ id: "wf-1", params: { skillCodingJobId: JOB.id } });
    await expect(instance.waitForStepResult({ name: "review-2" })).resolves.toBe("ended");
    await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
  });

  it("waits for the answer to a question, and goes on also without one", async () => {
    await addSkillCodingJob("running");
    const instance = await introspectWorkflowInstance(env.SKILL_CODING_JOB_WORKFLOW, "wf-4");
    onTestFinished(() => instance.dispose());
    await instance.modify(async (m) => {
      await m.mockStepResult({ name: "begin" }, JOB);
      await m.mockStepResult({ name: "model-1" }, { response: null });
      await m.mockStepResult({ name: "turn-1" }, "question");
      await m.mockEvent({ type: "answer-1", payload: {} });
      await m.mockStepResult({ name: "answered-1" }, "go_on");
      await m.mockStepResult({ name: "model-2" }, { response: null });
      await m.mockStepResult({ name: "turn-2" }, "question");
      await m.forceEventTimeout({ name: "answer-2" });
      await m.mockStepResult({ name: "answered-2" }, "ended");
    });
    await env.SKILL_CODING_JOB_WORKFLOW.create({ id: "wf-4", params: { skillCodingJobId: JOB.id } });
    await expect(instance.waitForStepResult({ name: "answered-2" })).resolves.toBe("ended");
    await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
  });

  it("fails the job when a turn keeps failing", async () => {
    await addSkillCodingJob("running");
    const instance = await introspectWorkflowInstance(env.SKILL_CODING_JOB_WORKFLOW, "wf-2");
    onTestFinished(() => instance.dispose());
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepResult({ name: "begin" }, JOB);
      await m.mockStepError({ name: "model-1" }, new Error("OpenAI is down"));
    });
    await env.SKILL_CODING_JOB_WORKFLOW.create({ id: "wf-2", params: { skillCodingJobId: JOB.id } });
    await expect(instance.waitForStatus("errored")).resolves.not.toThrow();
    expect(await skillCodingJobRow()).toMatchObject({ state: "failed", result: JSON.stringify({ kind: "error", error: "OpenAI is down" }) });
  });

  it("fails the job when it keeps failing to begin", async () => {
    await addSkillCodingJob("queued");
    const instance = await introspectWorkflowInstance(env.SKILL_CODING_JOB_WORKFLOW, "wf-3");
    onTestFinished(() => instance.dispose());
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "begin" }, new Error("D1 is down"));
    });
    await env.SKILL_CODING_JOB_WORKFLOW.create({ id: "wf-3", params: { skillCodingJobId: JOB.id } });
    await expect(instance.waitForStatus("errored")).resolves.not.toThrow();
    expect(await skillCodingJobRow()).toMatchObject({ state: "failed", result: JSON.stringify({ kind: "error", error: "D1 is down" }) });
  });
});

describe("what a job is at", () => {
  const doing = async () => JSON.parse((await env.DB.prepare("SELECT doing FROM skill_coding_jobs WHERE id = ?").bind(JOB.id).first<string>("doing")) ?? "null") as Doing;

  it("is kept while the LLM writes a call and while a tool runs, and cleared with the turn", async () => {
    await addSkillCodingJob("running");
    const file = { name: "write_file", arguments: '{"path":"skill.rb"}' };
    const model: SkillCodingModel = {
      turn: async (_input, onDoing) => {
        onDoing?.(null);
        onDoing?.(file);
        return {
          id: "r1",
          calls: [
            { id: "c1", name: "write_file", arguments: JSON.stringify({ path: "skill.rb", content: SOURCE }) },
            { id: "c2", name: "write_file", arguments: JSON.stringify({ path: "scenarios/a.json", content: "{}" }) },
            { id: "c3", name: "simulate", arguments: '{"scenario":"scenarios/a.json"}' },
          ],
          searches: 0,
          usd: 0.01,
        };
      },
    };
    const deps = depsOf(model);
    let during: Doing = null;
    deps.simulate.mockImplementation(async () => {
      during = await vi.waitFor(async () => {
        const now = await doing();
        expect(now?.name).toBe("simulate");
        return now;
      });
      return { ok: true, ms: 0, events: [] };
    });
    const asked = await skillCodingJobModelStep(JOB, 1, deps, LIMITS);
    expect(await doing()).toEqual(file);
    if ("ended" in asked) throw new Error("the job ended");
    await skillCodingJobTurnStep(JOB, 1, asked.response, deps);
    expect(during).toEqual({ name: "simulate", arguments: '{"scenario":"scenarios/a.json"}' });
    expect(await doing()).toBeNull();
  });

  it("does not stop the job when it cannot be written", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const db = { prepare: () => { throw new Error("D1 is down"); } } as unknown as D1Database;
    const { show, settled } = new SkillCodingJob(db, JOB.id).showDoing();
    show(null);
    await settled();
    expect(warn).toHaveBeenCalledWith({ skillCodingJobId: JOB.id, doingNotShown: "D1 is down" });
  });
});

describe("the LLM on OpenAI", () => {
  function clientOf(output: object[]) {
    const create = vi.fn(async (_body: Record<string, unknown>) => ({
      id: "resp_2",
      output,
      usage: { input_tokens: 1_000_000, output_tokens: 100_000, input_tokens_details: { cached_tokens: 0 } },
    }));
    return { client: { responses: { create } } as unknown as OpenAI, create };
  }

  it("goes on from the response before with the outputs, and returns the calls and the cost", async () => {
    const { client, create } = clientOf([
      { type: "web_search_call", id: "ws_1", status: "completed" },
      { type: "function_call", call_id: "call_1", name: "read_file", arguments: '{"path":"skill.rb"}' },
    ]);
    const turn = await openAISkillCoding(client, "gpt-6.1-sol", "medium").turn({
      previousId: "resp_1",
      outputs: [{ id: "call_0", output: "書きました。" }],
      searches: 2,
    });
    // 1M input tokens at $2, 100k output tokens at $10, and a search at $0.01.
    expect(turn).toMatchObject({ id: "resp_2", calls: [{ id: "call_1", name: "read_file", arguments: '{"path":"skill.rb"}' }], searches: 1, usd: 3.01 });
    const body = create.mock.calls[0][0];
    expect(body).toMatchObject({
      model: "gpt-6.1-sol",
      previous_response_id: "resp_1",
      input: [{ type: "function_call_output", call_id: "call_0", output: "書きました。" }],
      max_tool_calls: 2,
      reasoning: { effort: "medium", summary: "auto" },
    });
    expect((body.tools as { type: string }[]).at(-1)).toEqual({ type: "web_search" });
  });

  it("starts with the request, and leaves the search out when the job used it up", async () => {
    const { client, create } = clientOf([]);
    await openAISkillCoding(client, "gpt-6.1-sol").turn({ previousId: null, request: "つくってほしいこと", searches: 0 });
    const body = create.mock.calls[0][0];
    expect(body.input).toBe("つくってほしいこと");
    expect(body).not.toHaveProperty("previous_response_id");
    expect(body).not.toHaveProperty("max_tool_calls");
    expect((body.tools as { type: string }[]).every((tool) => tool.type === "function")).toBe(true);
  });

  const added = (output_index: number, item: object) => ({ type: "response.output_item.added", output_index, item });
  const written = (output_index: number, ...deltas: string[]) => deltas.map((delta) => ({ type: "response.function_call_arguments.delta", output_index, delta }));
  const streaming = (...args: Parameters<typeof streamOf>) => {
    const bodies: Record<string, unknown>[] = [];
    const fetch = async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>);
      return streamOf(...args);
    };
    return { model: openAISkillCoding(new OpenAI({ apiKey: "test-key", maxRetries: 0, fetch: fetch as typeof globalThis.fetch }), "gpt-6.1-sol"), bodies };
  };
  const INPUT = { previousId: null, request: "つくってほしいこと", searches: 1 };
  const usage = { input_tokens: 1_000_000, output_tokens: 0, input_tokens_details: { cached_tokens: 0 } };

  it("tells what the LLM is at while it answers, a file once its path is known", async () => {
    const output = [{ type: "function_call", call_id: "call_1", name: "write_file", arguments: '{"path":"skill.rb","content":"a = 1"}' }];
    const { model, bodies } = streaming({ status: "completed", id: "resp_3", output, usage } as object, [
      added(0, { type: "reasoning", id: "rs_1", summary: [] }),
      added(1, { type: "web_search_call", id: "ws_1", status: "in_progress" }),
      added(2, { type: "function_call", call_id: "call_1", name: "write_file", arguments: "" }),
      ...written(2, '{"pa', 'th":"ski', 'll.rb"', ',"content":"a = 1', '"}'),
      added(3, { type: "function_call", call_id: "call_2", name: "read_file", arguments: "" }),
      ...written(3, '{"path":"notes.md"}'),
    ]);
    const heard: Doing[] = [];
    const turn = await model.turn(INPUT, (doing) => heard.push(doing));
    expect(bodies[0].stream).toBe(true);
    expect(turn).toMatchObject({ id: "resp_3", calls: [{ id: "call_1", name: "write_file", arguments: output[0].arguments }], usd: 2 });
    expect(heard).toEqual([null, { name: "web_search", arguments: "{}" }, { name: "write_file", arguments: '{"path":"skill.rb"}' }]);
  });

  it("takes a response that was cut, as without a stream, and fails when the stream breaks off", async () => {
    const { model } = streaming({ status: "incomplete", id: "resp_4", output: [], usage } as object);
    expect(await model.turn(INPUT, () => {})).toMatchObject({ id: "resp_4", calls: [], usd: 2 });
    const broken = new OpenAI({ apiKey: "test-key", maxRetries: 0, fetch: async () => new Response('event: response.created\ndata: {"type":"response.created"}\n\n') });
    await expect(openAISkillCoding(broken, "gpt-6.1-sol").turn(INPUT, () => {})).rejects.toThrow("ended before the response did");
  });

  it("refuses a model without a price, as the cost limit needs it", () => {
    expect(() => openAISkillCoding(clientOf([]).client, "unknown-model")).toThrow("no price");
  });
});
