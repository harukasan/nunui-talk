import { applyTurn, type AskedModel, askModel, type SkillCodingDeps, type SkillCodingJobRequest, type ModelTurn } from "./agent";
import { SkillCodingJob } from "./job";

// A job from start to end, one turn at a time: what each step of the
// Workflow (workflow.ts) does. Every step may run again after a failure, so
// each one only moves the job on from the state it expects.

// When a job stops though it did not end in a turn (vars SKILL_CODING_JOB_MAX_*).
export interface Limits {
  turns: number;
  usd: number;
  minutes: number;
}

export function limitsOf(env: Pick<Env, "SKILL_CODING_JOB_MAX_TURNS" | "SKILL_CODING_JOB_MAX_USD" | "SKILL_CODING_JOB_MAX_MINUTES">): Limits {
  const number = (text: string, fallback: number) => {
    const value = Number(text);
    return text !== "" && Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    turns: number(env.SKILL_CODING_JOB_MAX_TURNS, 40),
    usd: number(env.SKILL_CODING_JOB_MAX_USD, 1),
    minutes: number(env.SKILL_CODING_JOB_MAX_MINUTES, 15),
  };
}

// The first step of turn n of a running job: asks the LLM, unless a limit is
// reached or the job no longer runs. Workflows keeps what it returns, so that
// a second step that runs again after a failure applies the same response,
// and what the LLM cost and searched is not used again.
export async function skillCodingJobModelStep(job: SkillCodingJobRequest, n: number, deps: SkillCodingDeps, limits: Limits): Promise<AskedModel> {
  const now = deps.now ?? Date.now;
  const skillCodingJob = new SkillCodingJob(deps.db, job.id);
  const record = await skillCodingJob.record();
  // The turn that submitted was kept, but the step that kept it did not
  // finish: the second step finds the kept turn and goes on to the review.
  if (record?.state === "reviewing") return { response: null };
  if (record?.state !== "running") return { ended: true };
  // A turn that ran already is not stopped by what it cost.
  if (!(await skillCodingJob.turn(n))) {
    const limit: keyof Limits | null =
      n > limits.turns ? "turns" : record.usd >= limits.usd ? "usd" : now() - record.createdAt > limits.minutes * 60_000 ? "minutes" : null;
    if (limit) {
      await skillCodingJob.end({ kind: "limit", limit }, now());
      return { ended: true };
    }
  }
  return askModel(job, n, deps);
}

// The second step of turn n: runs the calls of the response and keeps the
// turn. Returns whether the job goes on, waits for the review, or ended.
export async function skillCodingJobTurnStep(
  job: SkillCodingJobRequest,
  n: number,
  response: ModelTurn | null,
  deps: SkillCodingDeps,
): Promise<"go_on" | "review" | "ended"> {
  const now = deps.now ?? Date.now;
  const { outcome } = await applyTurn(job, n, response, deps);
  if (outcome.kind === "continue") return "go_on";
  // A submitted skill goes to the review; a missing part ends the job.
  const skillCodingJob = new SkillCodingJob(deps.db, job.id);
  if (outcome.kind === "submitted") {
    await skillCodingJob.submit(outcome);
    return "review";
  }
  await skillCodingJob.end(outcome, now());
  return "ended";
}

// Both steps of turn n, one after the other.
export async function skillCodingJobStep(job: SkillCodingJobRequest, n: number, deps: SkillCodingDeps, limits: Limits): Promise<"go_on" | "review" | "ended"> {
  const asked = await skillCodingJobModelStep(job, n, deps, limits);
  return "ended" in asked ? "ended" : skillCodingJobTurnStep(job, n, asked.response, deps);
}
