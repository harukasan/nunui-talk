import { SkillCodingJob } from "../skill-coding-job/job";
import type { SkillProposal } from "./proposal";
import { NuiSkills } from "./nui-skills";
import { OPEN_SKILL_CODING_JOB_SQL, STUCK_SKILL_CODING_JOB_MS } from "../skill-coding-job/values";

// How long after the offer the nui may accept it.
export const ACCEPT_MS = 2 * 60_000;

// name is the name of the skill to make: with remakes, that of a skill that
// the nui has, which is made again.
export type ProposeResult = { id: string; name: string; remakes: boolean } | { busy: true };
// again is set when an earlier call accepted the proposal and queued the job.
export type AcceptResult =
  | { accepted: true; skillCodingJobId: string; name: string; again?: true }
  | { accepted: false; why: "busy" | "not_found" };

// The proposals of the nuis to make skills. Tests pass a fake.
export interface SkillProposals {
  // Keeps a proposal, unless the nui has a job that is not over. One with the
  // name of a skill that the nui has is to make that skill again.
  propose(nuiId: string | null, proposal: SkillProposal): Promise<ProposeResult>;
  // Accepts a proposal of the nui that was offered just before and starts its
  // coding job, queued and handed to the job runner, unless the nui has a job
  // that is not over, or its skill of that name is no longer what the nui
  // asked about: one was saved, restored or deleted since. A proposal starts one
  // job at most: a nui that lost the answer calls again, and hears that it was
  // accepted while that job is not over. Throws when the runner did not take
  // it, and the job has failed; accepts when the runner failed to answer but
  // began the job.
  accept(nuiId: string | null, proposalId: string): Promise<AcceptResult>;
  // The name of the skill that a proposal of the nui is to make, and whether it
  // was accepted, or null when the nui has no such proposal.
  find(nuiId: string | null, proposalId: string): Promise<{ name: string; accepted: boolean } | null>;
}

// A nui without a client certificate is "", as in the skills.
const key = (nuiId: string | null) => nuiId ?? "";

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

// run hands a queued job to what runs it (the Workflow SKILL_CODING_JOB_WORKFLOW).
export function storedSkillProposals(
  db: D1Database,
  now: () => number = Date.now,
  run: (skillCodingJobId: string) => Promise<void> = async () => {},
): SkillProposals {
  return {
    async propose(nuiId, { name, summary, request }) {
      if (await SkillCodingJob.openFor(db, key(nuiId), now())) return { busy: true };
      const id = crypto.randomUUID();
      const had = await new NuiSkills(db, nuiId).findForProposal(name);
      await db
        .prepare(
          "INSERT INTO skill_proposals (id, nui_id, name, summary, request, skill_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id, key(nuiId), had?.name ?? name, summary, request, had?.id ?? null, now())
        .run();
      return { id, name: had?.name ?? name, remakes: had !== null };
    },
    async accept(nuiId, proposalId) {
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
          .bind(at, proposalId, key(nuiId), ACCEPT_MS, STUCK_SKILL_CODING_JOB_MS),
        ...job.queueStatements(key(nuiId), proposalId, at),
        job.recordStatement(),
      ];
      const results = await batchWithRetries(db, statements, skillCodingJobId);
      const queued = SkillCodingJob.recordIn(results[results.length - 1]);
      if (queued) {
        try {
          await run(skillCodingJobId);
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
      const begun = await SkillCodingJob.openForProposal(db, key(nuiId), proposalId);
      if (begun) return { accepted: true, skillCodingJobId: begun.id, name: begun.name, again: true };
      return { accepted: false, why: (await SkillCodingJob.openFor(db, key(nuiId), now())) ? "busy" : "not_found" };
    },
    async find(nuiId, proposalId) {
      const row = await db
        .prepare("SELECT name, accepted_at FROM skill_proposals WHERE id = ? AND nui_id = ?")
        .bind(proposalId, key(nuiId))
        .first<{ name: string; accepted_at: number | null }>();
      return row && { name: row.name, accepted: row.accepted_at !== null };
    },
  };
}
