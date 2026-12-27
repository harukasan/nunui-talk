import { applyTurn, askModel, type SkillCodingDeps, type SkillCodingJobRequest, type ModelTurn } from "./agent";
import { skillCodingJobNoticeStatement, skillCodingJobNoticeText } from "./notices";
import type { NeedsPart, Submitted } from "./tools";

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

// What result keeps of a job: what a turn handed in (a submitted skill waits
// for the review), why it stopped, or the skill that the review passed.
export type SkillCodingJobResult =
  | Submitted
  | NeedsPart
  | { kind: "limit"; limit: keyof Limits }
  | { kind: "error"; error: string }
  // Not over an hour after it was made: ended when the nui accepted another
  // proposal (STUCK_SKILL_CODING_JOB_MS).
  | { kind: "stuck" }
  | { kind: "review"; verdict: "fix" | "reject"; reasons: string[] }
  // The reviewer answered with no verdict, as when it refused.
  | { kind: "no_verdict"; why: string }
  // The review passed a new skill, but the nui has a skill of its name.
  | { kind: "name_taken" }
  | { kind: "saved"; skillId: number; version: number; state: "trial" | "draft" };

type SkillCodingJobRow = { id: string; name: string; request: string; state: string; usd: number; created_at: number };

// Ends a running job, one in review, or a queued one that failed to begin. A
// submitted skill waits for the review (state reviewing); a missing part, a
// limit or an error end the job, and the nui tells of it.
export async function endSkillCodingJob(db: D1Database, skillCodingJobId: string, result: SkillCodingJobResult, now = Date.now()): Promise<void> {
  const state = result.kind === "submitted" ? "reviewing" : result.kind === "needs_part" ? "needs_part" : "failed";
  const job = await db.prepare("SELECT name FROM skill_coding_jobs WHERE id = ?").bind(skillCodingJobId).first<{ name: string }>();
  if (!job) return;
  const ended = db
    .prepare(
      `UPDATE skill_coding_jobs SET state = ?, result = ?, ended_at = CASE WHEN ? = 'reviewing' THEN NULL ELSE ? END
       WHERE id = ? AND state IN ('queued', 'running', 'reviewing')`,
    )
    .bind(state, JSON.stringify(result), state, now, skillCodingJobId);
  const text = skillCodingJobNoticeText(job.name, result);
  await db.batch(text === null ? [ended] : [ended, skillCodingJobNoticeStatement(db, skillCodingJobId, text, now)]);
}

// What the first step of turn n came to: the job ended (a limit was reached,
// or it no longer runs), or the response of the LLM for the second step to
// apply; null when the turn is kept already.
export type ModelStepResult = { ended: true } | { response: ModelTurn | null };

// The first step of turn n of a running job: asks the LLM, unless a limit is
// reached or the job no longer runs. Workflows keeps what it returns, so that
// a second step that runs again after a failure applies the same response,
// and what the LLM cost and searched is not used again.
export async function skillCodingJobModelStep(job: SkillCodingJobRequest, n: number, deps: SkillCodingDeps, limits: Limits): Promise<ModelStepResult> {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const row = await db.prepare("SELECT * FROM skill_coding_jobs WHERE id = ?").bind(job.id).first<SkillCodingJobRow>();
  // The turn that submitted was kept, but the step that kept it did not
  // finish: the second step finds the kept turn and goes on to the review.
  if (row?.state === "reviewing") return { response: null };
  if (row?.state !== "running") return { ended: true };
  const ran = await db.prepare("SELECT 1 FROM skill_coding_job_turns WHERE skill_coding_job_id = ? AND n = ?").bind(job.id, n).first();
  // A turn that ran already is not stopped by what it cost.
  if (!ran) {
    const limit: keyof Limits | null =
      n > limits.turns ? "turns" : row.usd >= limits.usd ? "usd" : now() - row.created_at > limits.minutes * 60_000 ? "minutes" : null;
    if (limit) {
      await endSkillCodingJob(db, job.id, { kind: "limit", limit }, now());
      return { ended: true };
    }
  }
  return { response: await askModel(job, n, deps) };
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
  await endSkillCodingJob(deps.db, job.id, outcome, now());
  return outcome.kind === "submitted" ? "review" : "ended";
}

// Both steps of turn n, one after the other.
export async function skillCodingJobStep(job: SkillCodingJobRequest, n: number, deps: SkillCodingDeps, limits: Limits): Promise<"go_on" | "review" | "ended"> {
  const asked = await skillCodingJobModelStep(job, n, deps, limits);
  return "ended" in asked ? "ended" : skillCodingJobTurnStep(job, n, asked.response, deps);
}
