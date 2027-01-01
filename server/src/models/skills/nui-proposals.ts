import { SkillCodingJob } from "../skill-coding-job/job";
import type { NuiCodingJobs } from "../skill-coding-job/nui-coding-jobs";
import { OPEN_SKILL_CODING_JOB_SQL, STUCK_SKILL_CODING_JOB_MS } from "../skill-coding-job/values";
import type { Stores } from "../stores";
import type { NuiSkills } from "./nui-skills";
import type { SkillProposal } from "./proposal";

// How long after the offer the nui may accept it.
export const ACCEPT_MS = 2 * 60_000;

// name is the name of the skill to make: with remakes, that of a skill that
// the nui has, which is made again.
export type ProposeResult = { id: string; name: string; remakes: boolean } | { busy: true };
// again is set when an earlier call accepted the proposal and queued the job.
type Accepted = { accepted: true; skillCodingJobId: string; name: string; again?: true };
type Refused = { accepted: false; why: "busy" | "not_found" };
export type AcceptResult = Accepted | Refused;
// over is set when the proposal was accepted before, and its job has ended.
// name is null when the nui has no such proposal.
export type CheckResult = Accepted | (Refused & { name: string | null; over: boolean });

// How long to wait before each new try of the batch that accepts a proposal,
// in milliseconds. The nui waits for the answer, so the waits are short.
const ACCEPT_RETRY_MS = [100, 400];

// Runs the batch again when it failed. D1 may have written it though its answer
// was lost, and then the job is queued but nobody would hand it to the runner:
// it would keep the nui from another one for STUCK_SKILL_CODING_JOB_MS. Only for
// statements that change nothing when they run again.
async function batchWithRetries(db: D1Database, statements: D1PreparedStatement[], skillCodingJobId: string): Promise<D1Result[]> {
  for (const wait of ACCEPT_RETRY_MS) {
    try {
      return await db.batch(statements);
    } catch (e) {
      console.warn({ skillCodingJobId, error: e instanceof Error ? e.message : String(e), retryMs: wait });
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return db.batch(statements);
}

// The proposals of a nui to make skills.
export class NuiProposals {
  // A nui without a client certificate keeps its proposals under "", as its
  // skills.
  private readonly key: string;

  constructor(
    nuiId: string | null,
    private readonly stores: Stores,
    private readonly skills: NuiSkills,
    private readonly codingJobs: NuiCodingJobs,
  ) {
    this.key = nuiId ?? "";
  }

  // Keeps a proposal, unless the nui has a job that is not over. One with the
  // name of a skill that the nui has is to make that skill again.
  async propose({ name, summary, request }: SkillProposal): Promise<ProposeResult> {
    const { db, now } = this.stores;
    if (await this.codingJobs.open()) return { busy: true };
    const id = crypto.randomUUID();
    const had = await this.skills.findForProposal(name);
    await db
      .prepare("INSERT INTO skill_proposals (id, nui_id, name, summary, request, skill_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, this.key, had?.name ?? name, summary, request, had?.id ?? null, now())
      .run();
    return { id, name: had?.name ?? name, remakes: had !== null };
  }

  // Accepts a proposal that was offered just before and starts its coding job,
  // queued and handed to the job runner, unless the nui has a job that is not
  // over, or its skill of that name is no longer what the nui asked about: one
  // was saved, restored or deleted since. A proposal starts one job at most: a
  // nui that lost the answer calls again, and hears that it was accepted while
  // that job is not over. Throws when the runner did not take it, and the job
  // has failed; accepts when the runner failed to answer but began the job.
  async accept(proposalId: string): Promise<AcceptResult> {
    const { db, now, runner } = this.stores;
    const at = now();
    const job = new SkillCodingJob(db, crypto.randomUUID());
    const skillCodingJobId = job.id;
    // One transaction, so that two calls cannot both start a job: the
    // proposal is marked first, and the job is made only for the mark. A
    // job of the nui that is not over after STUCK_SKILL_CODING_JOB_MS ends as
    // stuck in it, only when the proposal is accepted, so that the nui keeps
    // one job that is not over, and the nui tells of it as of a failed job.
    // The batch may run again: once it was written, it changes nothing and
    // finds the same job.
    const statements = [
      db
        .prepare(
          `UPDATE skill_proposals SET accepted_at = ?1
           WHERE id = ?2 AND nui_id = ?3 AND accepted_at IS NULL AND created_at >= ?1 - ?4
             AND skill_id IS (SELECT s.id FROM skills s WHERE s.nui_id = ?3 AND s.name = skill_proposals.name AND s.deleted_at IS NULL)
             AND NOT EXISTS (SELECT 1 FROM skill_coding_jobs j
                             WHERE j.nui_id = ?3 AND j.state IN (${OPEN_SKILL_CODING_JOB_SQL}) AND j.created_at >= ?1 - ?5)`,
        )
        .bind(at, proposalId, this.key, ACCEPT_MS, STUCK_SKILL_CODING_JOB_MS),
      ...job.queueStatements(this.key, proposalId, at),
      job.recordStatement(),
    ];
    const results = await batchWithRetries(db, statements, skillCodingJobId);
    const queued = SkillCodingJob.recordIn(results[results.length - 1]);
    if (queued) {
      try {
        await runner.start(skillCodingJobId);
      } catch (e) {
        // A failed job does not keep the nui from offering again. The runner
        // may have begun the job though its answer was lost: then the job
        // goes on, and the proposal was accepted.
        const error = e instanceof Error ? e.message : String(e);
        if (await job.failIfQueued(error, now())) throw e;
        console.warn({ skillCodingJobId, error, began: true });
      }
      return { accepted: true, skillCodingJobId, name: queued.name };
    }
    const begun = await this.codingJobs.openForProposal(proposalId);
    if (begun) return { accepted: true, skillCodingJobId: begun.id, name: begun.name, again: true };
    return { accepted: false, why: (await this.codingJobs.open()) ? "busy" : "not_found" };
  }

  // For a nui that did not hear whether it was accepted: accepts the proposal
  // if it can still be, and tells what became of it otherwise.
  async check(proposalId: string): Promise<CheckResult> {
    const accepted = await this.accept(proposalId);
    if (accepted.accepted) return accepted;
    const row = await this.stores.db
      .prepare("SELECT name, accepted_at FROM skill_proposals WHERE id = ? AND nui_id = ?")
      .bind(proposalId, this.key)
      .first<{ name: string; accepted_at: number | null }>();
    return { ...accepted, name: row?.name ?? null, over: row !== null && row.accepted_at !== null };
  }
}
