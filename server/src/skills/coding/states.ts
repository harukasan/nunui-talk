import type { SkillCodingJobRequest } from "./agent";
import type { SkillCodingJobResult } from "./job";

// The states of a coding job (skill_coding_jobs.state) and the moves out of queued,
// which other modules share. It imports only types, so that importing it
// makes no import cycle.

// The states of a job that is not over: a nui has one at most.
export const OPEN_SKILL_CODING_JOB_STATES = ["queued", "waiting_owner", "running", "reviewing"] as const;
// A job that is not over after this long is taken as stuck, and no longer
// keeps its nui from making another skill: it ends (failed, with
// STUCK_SKILL_CODING_JOB_RESULT) when the nui accepts another proposal.
export const STUCK_SKILL_CODING_JOB_MS = 60 * 60_000;
export const STUCK_SKILL_CODING_JOB_RESULT = { kind: "stuck" } as const satisfies SkillCodingJobResult;

// A coding job, as the acceptance of its proposal and the Workflow that runs
// it move it on from queued. Each move is one conditional update and tells
// whether it happened, so that the two agree on what came first: a Workflow
// may begin the job before the acceptance hears that the Workflow was made.
export class SkillCodingJob {
  // Whether the nui ("" without a client certificate) has a job that is not
  // over. One that is stuck does not count.
  static async isOpenFor(db: D1Database, nuiId: string, now: number): Promise<boolean> {
    const open = OPEN_SKILL_CODING_JOB_STATES.map((s) => `'${s}'`).join(", ");
    const row = await db
      .prepare(`SELECT 1 FROM skill_coding_jobs WHERE nui_id = ? AND state IN (${open}) AND created_at >= ? LIMIT 1`)
      .bind(nuiId, now - STUCK_SKILL_CODING_JOB_MS)
      .first();
    return row !== null;
  }

  constructor(
    private readonly db: D1Database,
    readonly id: string,
  ) {}

  // queued → running. True when this call began the job.
  async begin(): Promise<boolean> {
    const { meta } = await this.db.prepare("UPDATE skill_coding_jobs SET state = 'running' WHERE id = ? AND state = 'queued'").bind(this.id).run();
    return meta.changes > 0;
  }

  // queued → failed, when what runs the job may not have taken it. True when
  // this call failed the job; false when it had begun or ended already.
  async failIfQueued(error: string, now: number): Promise<boolean> {
    const { meta } = await this.db
      .prepare("UPDATE skill_coding_jobs SET state = 'failed', ended_at = ?, result = ? WHERE id = ? AND state = 'queued'")
      .bind(now, JSON.stringify({ kind: "error", error: error.slice(0, 500) }), this.id)
      .run();
    return meta.changes > 0;
  }

  // Whether the job is in the state now. A step that sends requests out asks
  // it before each of them, as the job may be stopped, or taken as stuck,
  // while the step runs.
  async isIn(state: (typeof OPEN_SKILL_CODING_JOB_STATES)[number]): Promise<boolean> {
    const row = await this.db.prepare("SELECT 1 FROM skill_coding_jobs WHERE id = ? AND state = ?").bind(this.id, state).first();
    return row !== null;
  }

  // What the coding agent is asked, while the job runs; null when it is not
  // running.
  async running(): Promise<SkillCodingJobRequest | null> {
    const row = await this.db
      .prepare("SELECT id, name, request FROM skill_coding_jobs WHERE id = ? AND state = 'running'")
      .bind(this.id)
      .first<SkillCodingJobRequest>();
    return row && { id: row.id, name: row.name, request: row.request };
  }
}
