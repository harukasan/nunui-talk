import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SkillCodingJob } from "../src/models/skill-coding-job/job";
import { SkillCodingJobWorkflow } from "../src/jobs/skill-coding/workflow";
import { SkillProposal } from "../src/models/skills/proposal";
import { Nui } from "../src/models/nui";
import { streamOf } from "./sources";
import { storesOf } from "./tables";
import { OPEN_SKILL_CODING_JOB_STATES } from "../src/models/skill-coding-job/values";

// Runs a whole coding job, from the accepted proposal to its end, once for
// each fault at each place where the job waits for D1 or for a request, and
// checks what must hold whatever happens (the end of run). The places are found
// by running the job without a fault, so a new step or statement needs no change
// here.

// stop: the owner stops the job, before D1 answers or while a request is out.
// fail: it fails once, and nothing was written. answer lost: D1 wrote it, but
// the job hears of a failure. down: it fails each time the step tries it again.
// stop and fail: the owner stops the job, and then the request fails.
const FAULTS = {
  d1: ["stop", "fail", "answer lost", "down"],
  request: ["stop", "fail", "stop and fail"],
} as const;
type Place = { kind: keyof typeof FAULTS; name: string };
type Fault = { at: number; type: (typeof FAULTS)[Place["kind"]][number] };

const NUI = "nunui-1";
const call = (name: string, args: object) => ({ type: "function_call", call_id: name + JSON.stringify(args).length, name, arguments: JSON.stringify(args) });
const write = (path: string, content: string) => call("write_file", { path, content });
const SUBMIT = call("submit", { summary: "あかく光る", seconds: 5 });
// The turns of the coding agent. Two scenarios, as the job may be stopped
// between them.
const TURNS = [
  [
    write("skill.rb", "Light.color(255, 0, 0)\nsleep_ms(500)\nLight.off"),
    write("scenarios/a.json", "{}"),
    write("scenarios/bc.json", "{}"),
    call("fetch_page", { url: "https://example.com/" }),
    SUBMIT,
  ],
  [call("patch_file", { path: "skill.rb", old: "500", new: "900" }), SUBMIT],
];
// The turns of an agent that asks a question, which nobody answers.
const ASKING_TURNS = [
  [...TURNS[0].slice(0, 2), call("ask_question", { question: "なんかい/ひかる？", choices: ["いっかい", "にかい"] })],
  [SUBMIT],
];
const CHECKS = { matches_request: true, speech_ok: true, light_sound_ok: true, ends: true, server_calls_ok: true, summary_matches: true };
const verdict = (verdict: string) => ({ type: "output_text", annotations: [], text: JSON.stringify({ verdict, reasons: [], checks: CHECKS }) });
const REFUSAL = { type: "refusal", refusal: "no" };
const OPEN: ReadonlySet<string> = new Set(OPEN_SKILL_CODING_JOB_STATES);
const isOver = (state: string | undefined) => state !== undefined && !OPEN.has(state);
const TURN_USD = 0.1;
const REVIEW_USD = 0.05;

// Runs the job with the fault, and returns the places it passed and what went
// wrong.
async function run(turns: object[][], reviews: object[], fault?: Fault): Promise<{ places: Place[]; problems: string[]; state?: string }> {
  const places: Place[] = [];
  const late = new Set<string>();
  let [step, down, paid] = ["accept", "", 0];
  const job = () => env.DB.prepare("SELECT id, state, usd FROM skill_coding_jobs").first<{ id: string; state: string; usd: number }>();
  const stop = async () => {
    const found = await job();
    if (found) await new SkillCodingJob(env.DB, found.id).stop();
  };

  // Does what the job waits for, with the fault when it is its turn.
  async function at<T>(kind: Place["kind"], what: string, act: () => Promise<T>): Promise<T> {
    const name = `${step}: ${what}`;
    if (name === down) throw new Error("down");
    const type = fault?.at === places.push({ kind, name }) - 1 ? fault.type : null;
    if (type === "down") down = name;
    if (type === "stop and fail") await stop();
    if (type === "fail" || type === "down" || type === "stop and fail") throw new Error(type);
    // D1 answers as the job is after the stop; a request was sent before it.
    if (type === "stop" && kind === "d1") await stop();
    const result = await act();
    if (type === "stop" && kind === "request") await stop();
    if (type === "answer lost") throw new Error(type);
    return result;
  }
  async function request<T>(what: string, act: () => Promise<T>): Promise<T> {
    if (isOver((await job())?.state)) late.add(`${step} sent a request (${what}) after the job was over`);
    return at("request", what, act);
  }

  type Statement = D1PreparedStatement & { real: D1PreparedStatement };
  const statement = (sql: string, real: D1PreparedStatement): Statement => {
    const what = sql.replace(/\s+/g, " ").slice(0, 60);
    return {
      real,
      bind: (...values: unknown[]) => statement(sql, real.bind(...values)),
      run: () => at("d1", what, () => real.run()),
      all: () => at("d1", what, () => real.all()),
      first: () => at("d1", what, () => real.first()),
    } as unknown as Statement;
  };
  const DB = {
    prepare: (sql: string) => statement(sql, env.DB.prepare(sql)),
    batch: (statements: Statement[]) => at("d1", "batch", () => env.DB.batch(statements.map((s) => s.real))),
  } as unknown as D1Database;

  const answer = (usd: number, id: string, output: object[]) => {
    paid += usd;
    // At the price of the output tokens, 10 dollars per 1M.
    return { object: "response", id, output, usage: { input_tokens: 0, output_tokens: usd * 100_000 } };
  };
  // A turn is streamed, with the events that tell what the LLM is at.
  const stream = (response: { output: object[]; status?: string }) =>
    streamOf(response, [
      { type: "response.output_item.added", output_index: 0, item: { type: "reasoning" } } as { type: string },
      ...(response.output as { arguments: string }[]).flatMap((item, i) => [
        { type: "response.output_item.added", output_index: i + 1, item },
        { type: "response.function_call_arguments.delta", output_index: i + 1, delta: item.arguments },
      ]),
    ]);
  let reviewed = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (!new Request(url).url.includes("openai")) return request("page", async () => new Response("page", { headers: { "content-type": "text/plain" } }));
    const body = JSON.parse(init?.body as string) as { text?: object; previous_response_id?: string };
    const n = Number(body.previous_response_id ?? 0);
    const answered = body.text
      ? request("reviewer", async () => Response.json(answer(REVIEW_USD, "review", [{ type: "message", content: [reviews[reviewed++]] }])))
      : request("model", async () => stream(answer(TURN_USD, String(n + 1), turns[n] ?? [SUBMIT])));
    return answered.catch((e: Error) => Response.json({ error: { message: e.message } }, { status: 500, headers: { "retry-after-ms": "1" } }));
  });
  const SIMULATOR = { newUniqueId: () => "", get: () => ({ run: () => request("simulator", async () => ({ ok: true, ms: 500, events: [] })) }) };
  const jobEnv = { ...env, DB, SIMULATOR, LLM_MODEL: "gpt-6.1-sol", SKILL_CODING_JOB_MAX_USD: "5" } as unknown as Env;

  // Workflows: a step that fails runs again, twice at most.
  const steps = {
    async do(name: string, ...rest: unknown[]) {
      for (let tries = 1; ; tries++) {
        step = name;
        try {
          return await (rest.at(-1) as () => Promise<unknown>)();
        } catch (e) {
          if (tries === 3) throw e;
        }
      }
    },
    waitForEvent: async () => Promise.reject(new Error("nobody answered")),
  };

  let started: string | null = null;
  const start = (id: string) => at("d1", "create the Workflow", async () => void (started = id));
  const { proposals } = new Nui(NUI, storesOf({ db: DB, runner: { start, answered: async () => {} } }));
  const proposal = SkillProposal.create({ name: "ひかる", summary: "あかく光る", request: "あかく光って" }) as SkillProposal;
  const { id } = (await new Nui(NUI, storesOf()).proposals.propose(proposal)) as { id: string };
  await proposals.accept(id).catch(() => {});
  if (started) {
    const event = { payload: { skillCodingJobId: started } };
    await SkillCodingJobWorkflow.prototype.run.call({ env: jobEnv } as never, event as never, steps as never).catch(() => {});
  }

  // What must hold at the end, whatever happened.
  const problems = [...late];
  const end = await job();
  if (end) {
    if (!isOver(end.state)) problems.push(`the job stays ${end.state}`);
    const saved = (await env.DB.prepare("SELECT 1 FROM skills WHERE nui_id = ?").bind(NUI).first()) !== null;
    if (saved !== (end.state === "done")) problems.push(`the job is ${end.state}, and its skill is ${saved ? "" : "not "}saved`);
    // A step that failed every time cannot keep what it cost.
    if (!down && Math.abs(end.usd - paid) > 1e-6) problems.push(`the job cost ${paid.toFixed(2)} dollars, but keeps ${end.usd.toFixed(2)}`);
  }
  return { places, problems, state: end?.state };
}

describe("a coding job with a fault", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  it.each([
    ["is fixed once and saved", "done", TURNS, [verdict("fix"), verdict("pass")]],
    ["gets no verdict", "failed", TURNS, [REFUSAL]],
    ["asks a question", "done", ASKING_TURNS, [verdict("pass")]],
  ])("ends well when it %s", { timeout: 120_000 }, async (_name, state, turns, reviews) => {
    const clear = () => env.DB.batch(["skill_coding_jobs", "skill_proposals", "skills"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
    await clear();
    const { places, ...ended } = await run(turns, reviews);
    expect(ended).toEqual({ problems: [], state });

    const found: string[] = [];
    for (const [i, place] of places.entries()) {
      for (const type of FAULTS[place.kind]) {
        await clear();
        const { problems } = await run(turns, reviews, { at: i, type });
        found.push(...problems.map((problem) => `${type} at ${place.name} → ${problem}`));
      }
    }
    expect(found).toEqual([]);
  });
});
