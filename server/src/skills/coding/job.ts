import { type SkillCodingDeps, type SkillCodingJob, runSkillCodingTurn } from "./agent";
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

// What result keeps of a job that ended: how it ended in a turn, or why it
// stopped.
export type SkillCodingJobResult = Submitted | NeedsPart | { kind: "limit"; limit: keyof Limits } | { kind: "error"; error: string };

type SkillCodingJobRow = { id: string; name: string; request: string; state: string; usd: number; created_at: number };

// Starts a queued job, and returns it while it runs; null when it ended or was
// stopped before.
export async function beginSkillCodingJob(db: D1Database, skillCodingJobId: string): Promise<SkillCodingJob | null> {
  await db.prepare("UPDATE skill_coding_jobs SET state = 'running' WHERE id = ? AND state = 'queued'").bind(skillCodingJobId).run();
  const row = await db.prepare("SELECT * FROM skill_coding_jobs WHERE id = ?").bind(skillCodingJobId).first<SkillCodingJobRow>();
  if (row?.state !== "running") return null;
  return { id: row.id, name: row.name, request: row.request };
}

// Ends a running job, or a queued one that failed to begin. A submitted skill
// waits for the review (state reviewing); a missing part, a limit or an error
// end the job.
export async function endSkillCodingJob(db: D1Database, skillCodingJobId: string, result: SkillCodingJobResult, now = Date.now()): Promise<void> {
  const state = result.kind === "submitted" ? "reviewing" : result.kind === "needs_part" ? "needs_part" : "failed";
  await db
    .prepare(
      `UPDATE skill_coding_jobs SET state = ?, result = ?, ended_at = CASE WHEN ? = 'reviewing' THEN NULL ELSE ? END
       WHERE id = ? AND state IN ('queued', 'running')`,
    )
    .bind(state, JSON.stringify(result), state, now, skillCodingJobId)
    .run();
}

// Runs turn n of a running job, unless a limit is reached or the job no longer
// runs. Returns whether the job goes on.
export async function skillCodingJobStep(job: SkillCodingJob, n: number, deps: SkillCodingDeps, limits: Limits): Promise<"go_on" | "ended"> {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const row = await db.prepare("SELECT * FROM skill_coding_jobs WHERE id = ?").bind(job.id).first<SkillCodingJobRow>();
  if (row?.state !== "running") return "ended";
  const ran = await db.prepare("SELECT 1 FROM skill_coding_job_turns WHERE skill_coding_job_id = ? AND n = ?").bind(job.id, n).first();
  // A turn that ran already is not stopped by what it cost.
  if (!ran) {
    const limit: keyof Limits | null =
      n > limits.turns ? "turns" : row.usd >= limits.usd ? "usd" : now() - row.created_at > limits.minutes * 60_000 ? "minutes" : null;
    if (limit) {
      await endSkillCodingJob(db, job.id, { kind: "limit", limit }, now());
      return "ended";
    }
  }
  const { outcome } = await runSkillCodingTurn(job, n, deps);
  if (outcome.kind === "continue") return "go_on";
  // A submitted skill goes to the review; a missing part ends the job.
  await endSkillCodingJob(db, job.id, outcome, now());
  return "ended";
}
