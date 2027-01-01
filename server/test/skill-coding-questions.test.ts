import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillCodingModel } from "../src/jobs/skill-coding/agent";
import { Nui } from "../src/models/nui";
import { SkillCodingJob } from "../src/models/skill-coding-job/job";
import { ASK_AGAIN_MS, questionCode, usesAnswerQuestion } from "../src/models/skill-coding-job/questions";
import { skillReviewInput } from "../src/jobs/skill-coding/review";
import { skillCodingJobAnswerStep, skillCodingJobModelStep, skillCodingJobStep } from "../src/jobs/skill-coding/steps";
import { checkSyntax } from "../src/picoruby/syntax";
import { simulate } from "../src/clients/simulator/simulate";
import { noGitHub } from "./sources";
import { storesOf } from "./tables";
import type { Limits, ModelTurn } from "../src/models/skill-coding-job/values";

const JOB = { id: "job-1", name: "くいず", request: "クイズを出す" };
const NUI = "nunui-1";
const LIMITS: Limits = { turns: 10, usd: 5, minutes: 15 };
const ASK = { name: "ask_question", arguments: { question: "なんもん/だす？", choices: ["さんもん", "ごもん"] } };
const NOTES = { name: "write_file", arguments: { path: "notes.md", content: "あとで" } };

function modelOf(...turns: { name: string; arguments: object }[][]) {
  let n = 0;
  const turn = vi.fn<SkillCodingModel["turn"]>(async () => {
    const calls = turns[n++] ?? [];
    return {
      id: `r${n}`,
      calls: calls.map((c, i) => ({ id: `c${n}-${i}`, name: c.name, arguments: JSON.stringify(c.arguments) })),
      searches: 0,
      usd: 0.01,
    } satisfies ModelTurn;
  });
  return { turn };
}

let now = 0;
const depsOf = (model: SkillCodingModel) => ({
  db: env.DB,
  model,
  checkSyntax,
  simulate: vi.fn(async () => ({ ok: true, ms: 0, events: [] })),
  fetchPage: vi.fn(async () => ""),
  github: noGitHub,
  now: () => now,
});
const stateOf = () => env.DB.prepare("SELECT state FROM skill_coding_jobs WHERE id = ?").bind(JOB.id).first("state");
const outputsOf = async (n: number) =>
  (JSON.parse((await env.DB.prepare("SELECT outputs FROM skill_coding_job_turns WHERE n = ?").bind(n).first<string>("outputs"))!) as { output: string }[]).map((o) => o.output);
const goOn = vi.fn(async () => {});
const jobsOf = (nuiId: string) => new Nui(nuiId, storesOf({ now: () => now, runner: { start: async () => {}, answered: goOn } })).codingJobs;

beforeEach(async () => {
  now = 0;
  goOn.mockReset();
  await env.DB.prepare("DELETE FROM skill_coding_jobs").run();
  await env.DB.prepare("INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at) VALUES (?, ?, 'create', 'running', ?, ?, 0)")
    .bind(JOB.id, NUI, JOB.name, JOB.request)
    .run();
});

describe("a question of the coding agent", () => {
  it("makes the job wait, and gives the answer to the agent", async () => {
    const model = modelOf([ASK, NOTES], []);
    const deps = depsOf(model);
    expect(await skillCodingJobStep(JOB, 1, deps, LIMITS)).toBe("question");
    expect(await stateOf()).toBe("waiting_owner");
    expect((await outputsOf(1))[1]).toContain("質問の答えを待つので");
    // The step that runs again asks nothing twice.
    expect(await skillCodingJobStep(JOB, 1, deps, LIMITS)).toBe("question");
    expect(model.turn).toHaveBeenCalledTimes(1);

    const next = await jobsOf(NUI).questionToAsk();
    expect(next).toMatchObject({ name: "くいず", question: { question: "なんもん/だす？", choices: ["さんもん", "ごもん"], asked: 0 } });
    expect(await jobsOf("nunui-2").questionToAsk()).toBeNull();
    expect(await jobsOf("nunui-2").answer(next!.question.id, "ごもん")).toBe(false);
    expect(await jobsOf(NUI).answer(next!.question.id, "ななもん")).toBe(true);
    expect(goOn).toHaveBeenCalledExactlyOnceWith(JOB.id, 1);
    // Only the first answer counts.
    expect(await jobsOf(NUI).answer(next!.question.id, "ごもん")).toBe(false);

    expect(await skillCodingJobAnswerStep(JOB, 1, deps)).toBe("go_on");
    expect(await skillCodingJobAnswerStep(JOB, 1, deps)).toBe("go_on");
    expect(await stateOf()).toBe("running");
    expect((await outputsOf(1))[0]).toContain(": ななもん\n");
    expect(await skillCodingJobStep(JOB, 2, deps, LIMITS)).toBe("go_on");
    expect(model.turn.mock.calls[1][0].outputs?.[0].output).toContain(": ななもん\n");
  });

  it("goes on with the first choice when nobody answers", async () => {
    const deps = depsOf(modelOf([ASK]));
    await skillCodingJobStep(JOB, 1, deps, LIMITS);
    const { question } = (await jobsOf(NUI).questionToAsk())!;
    expect(await skillCodingJobAnswerStep(JOB, 1, deps)).toBe("go_on");
    expect((await outputsOf(1))[0]).toBe("答えはありませんでした。「さんもん」に決めて進めてください。");
    // The answer comes too late.
    expect(await jobsOf(NUI).answer(question.id, "ごもん")).toBe(false);
  });

  it("is kept when what runs the job cannot be told of the answer", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    const deps = depsOf(modelOf([ASK]));
    await skillCodingJobStep(JOB, 1, deps, LIMITS);
    goOn.mockRejectedValue(new Error("Workflows"));
    expect(await jobsOf(NUI).answer((await jobsOf(NUI).questionToAsk())!.question.id, "ごもん")).toBe(true);
    await skillCodingJobAnswerStep(JOB, 1, deps);
    expect((await outputsOf(1))[0]).toContain(": ごもん\n");
  });

  it("is asked twice, a while apart", async () => {
    await skillCodingJobStep(JOB, 1, depsOf(modelOf([ASK])), LIMITS);
    const { question } = (await jobsOf(NUI).questionToAsk())!;
    await jobsOf(NUI).markAsked(question.id);
    now = ASK_AGAIN_MS - 1;
    expect(await jobsOf(NUI).questionToAsk()).toBeNull();
    now = ASK_AGAIN_MS;
    expect((await jobsOf(NUI).questionToAsk())!.question.asked).toBe(1);
    await jobsOf(NUI).markAsked(question.id);
    now = 10 * ASK_AGAIN_MS;
    expect(await jobsOf(NUI).questionToAsk()).toBeNull();
  });

  it("does not count the wait in the minutes of the job", async () => {
    const deps = depsOf(modelOf([ASK], [], []));
    await skillCodingJobStep(JOB, 1, deps, LIMITS);
    now = 5 * 60_000;
    await skillCodingJobAnswerStep(JOB, 1, deps);
    now = 20 * 60_000;
    expect(await skillCodingJobStep(JOB, 2, deps, LIMITS)).toBe("go_on");
    now += 1;
    expect(await skillCodingJobModelStep(JOB, 3, deps, LIMITS)).toHaveProperty("ended");
  });

  it("does not count the wait after the answer either, when the job was not told of it", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    const deps = depsOf(modelOf([ASK], []));
    await skillCodingJobStep(JOB, 1, deps, LIMITS);
    goOn.mockRejectedValue(new Error("Workflows"));
    now = 60_000;
    await jobsOf(NUI).answer((await jobsOf(NUI).questionToAsk())!.question.id, "ごもん");
    now = 5 * 60_000;
    await skillCodingJobAnswerStep(JOB, 1, deps);
    now = 20 * 60_000;
    expect(await skillCodingJobStep(JOB, 2, deps, LIMITS)).toBe("go_on");
  });

  it("ends with a job that was stopped, before and after it asked", async () => {
    const deps = depsOf(modelOf([ASK]));
    await skillCodingJobStep(JOB, 1, deps, LIMITS);
    const { question } = (await jobsOf(NUI).questionToAsk())!;
    await new SkillCodingJob(env.DB, JOB.id).stop();
    expect(await jobsOf(NUI).questionToAsk()).toBeNull();
    expect(await jobsOf(NUI).answer(question.id, "ごもん")).toBe(false);
    expect(await skillCodingJobAnswerStep(JOB, 1, deps)).toBe("ended");
    expect(await stateOf()).toBe("stopped");
    expect(await new SkillCodingJob(env.DB, JOB.id).ask(2, { kind: "question", question: "なに？", choices: ["あ", "い"] }, 0)).toBe(false);
  });

  it("is refused after the second, and when the nui could not say or hear it", async () => {
    const deps = depsOf(
      modelOf(
        [
          { name: "ask_question", arguments: { question: "何問？", choices: ["さんもん", "ごもん"] } },
          { name: "ask_question", arguments: { question: 'なに"？', choices: ["さんもん", "ごもん"] } },
          { name: "ask_question", arguments: { question: "なに？", choices: ["さんもん"] } },
          { name: "ask_question", arguments: { question: "なに？", choices: ["さんもん", "五問"] } },
          { name: "ask_question", arguments: { question: "なに？", choices: ["さんもん", "さんもん"] } },
        ],
        [ASK],
        [ASK],
        [ASK],
      ),
    );
    expect(await skillCodingJobStep(JOB, 1, deps, LIMITS)).toBe("go_on");
    for (const output of await outputsOf(1)) expect(output).toMatch(/^エラー: /);
    for (const n of [2, 3]) {
      expect(await skillCodingJobStep(JOB, n, deps, LIMITS)).toBe("question");
      await skillCodingJobAnswerStep(JOB, n, deps);
    }
    expect(await skillCodingJobStep(JOB, 4, deps, LIMITS)).toBe("go_on");
    expect((await outputsOf(4))[0]).toContain("2回まで");
  });
});

describe("the code that asks", () => {
  const QUESTION = { id: "q-1", question: "なんもん/だす？", choices: ["さんもん", "ごもん"], asked: 0, answer: null };
  const run = async (asked: number, answer: string | null) => {
    const { ok, events } = await simulate(questionCode("くいず", { ...QUESTION, asked }), { listen: [answer] });
    expect(ok).toBe(true);
    return events.filter((e) => e.call !== "listen").map((e) => [e.call, ...(e.args ?? [])]);
  };

  it("gives any answer to the server", async () => {
    // The simulator has no server that waits, so the code says it is too late.
    expect(await run(0, "ななもん")).toEqual([
      ["say", "くいずの/わざの/ことで、おしえてね。なんもん/だす？"],
      ["Skill.answer_question", "q-1", "ななもん"],
      ["say", "ごめんね、もう/きめて/つくって/いるよ。"],
    ]);
  });

  it("asks again later when it heard nothing, and tells the server the second time", async () => {
    expect((await run(0, null)).slice(1)).toEqual([["say", "また/あとで/きくね。"]]);
    expect(await run(1, null)).toEqual([
      ["say", "くいずの/わざの/ことで、もういちど/おしえてね。なんもん/だす？"],
      ["Skill.answer_question", "q-1", null],
      ["say", "じゃあ、さんもんで/つくるね。"],
    ]);
  });

  it("is told apart from the code of the LLM", () => {
    expect(usesAnswerQuestion(questionCode("くいず", QUESTION))).toBe(true);
    expect(usesAnswerQuestion('say("やあ。")')).toBe(false);
  });
});

it("gives the reviewer the questions and the answers", () => {
  const question = { id: "q-1", question: "なんもん/だす？", choices: ["さんもん", "ごもん"], asked: 1 };
  const input = skillReviewInput({
    request: "クイズ",
    questions: [{ ...question, answer: "ごもん" }, { ...question, answer: null }],
    source: "",
    summary: "",
    seconds: 1,
    simulations: [],
  });
  expect(input).toContain("「なんもん/だす？」（候補: さんもん、ごもん）: ごもん");
  expect(input).toContain("答えなし。「さんもん」に決めた");
});
