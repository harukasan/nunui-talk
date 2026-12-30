import type { SkillState } from "../skills/values";
import type { Stores } from "../stores";
import { MAX_NOTICES, type SkillCodingJobNotice, skillCodingJobNoticeText } from "./notices";
import { ASK_AGAIN_MS, MAX_ASKS } from "./questions";
import { questionOf, type QuestionRow } from "./rows";
import {
  OPEN_SKILL_CODING_JOB_SQL,
  type OpenSkillCodingJob,
  type OpenSkillCodingJobState,
  type SkillCodingJobQuestion,
  type SkillCodingJobResult,
  STUCK_SKILL_CODING_JOB_MS,
} from "./values";

type UnreadRow = { id: string; name: string; result: string | null; skill_state: SkillState | null };

// The coding jobs of a nui: the one that goes on, what it asks, and what the
// nui is still to tell of those that ended. What runs one job is in
// SkillCodingJob.
export class NuiCodingJobs {
  // A nui without a client certificate keeps its jobs under "", as its skills.
  private readonly key: string;

  constructor(
    nuiId: string | null,
    private readonly stores: Stores,
  ) {
    this.key = nuiId ?? "";
  }

  // The job that is not over, nor stuck, or null.
  async open(): Promise<OpenSkillCodingJob | null> {
    const { db, now } = this.stores;
    const row = await db
      .prepare(`SELECT name, state, kind, created_at FROM skill_coding_jobs WHERE nui_id = ? AND state IN (${OPEN_SKILL_CODING_JOB_SQL}) AND created_at >= ? LIMIT 1`)
      .bind(this.key, now() - STUCK_SKILL_CODING_JOB_MS)
      .first<{ name: string; state: OpenSkillCodingJobState; kind: "create" | "repair"; created_at: number }>();
    return row && { name: row.name, state: row.state, remakes: row.kind === "repair", createdAt: row.created_at };
  }

  // The job that a proposal queued, while it is not over, or null.
  async openForProposal(proposalId: string): Promise<{ id: string; name: string } | null> {
    return this.stores.db
      .prepare(`SELECT id, name FROM skill_coding_jobs WHERE skill_proposal_id = ? AND nui_id = ? AND state IN (${OPEN_SKILL_CODING_JOB_SQL})`)
      .bind(proposalId, this.key)
      .first<{ id: string; name: string }>();
  }

  // The notices of the jobs that ended that the nui did not tell yet, oldest
  // first. The speech is chosen now, from the skill as it is: its owner may
  // have stopped it, or let a draft be used, since the job saved it.
  async unreadNotices(): Promise<SkillCodingJobNotice[]> {
    const { results } = await this.stores.db
      .prepare(
        `SELECT n.id, j.name, j.result, s.state AS skill_state
         FROM skill_coding_job_notices n JOIN skill_coding_jobs j ON j.id = n.skill_coding_job_id LEFT JOIN skills s ON s.id = j.skill_id
         WHERE n.nui_id = ? AND n.sent_at IS NULL ORDER BY n.created_at, n.rowid LIMIT ?`,
      )
      .bind(this.key, MAX_NOTICES)
      .all<UnreadRow>();
    const notices: SkillCodingJobNotice[] = [];
    for (const row of results) {
      const text = row.result === null ? null : skillCodingJobNoticeText(row.name, JSON.parse(row.result) as SkillCodingJobResult, row.skill_state);
      if (text !== null) notices.push({ id: row.id, text });
    }
    return notices;
  }

  // Marks notices as sent: a frame or a response that had their text went out
  // to the nui.
  async markSent(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.stores.db
      .prepare(`UPDATE skill_coding_job_notices SET sent_at = ? WHERE id IN (${ids.map(() => "?").join(", ")}) AND sent_at IS NULL`)
      .bind(this.stores.now(), ...ids)
      .run();
  }

  // The question that the nui asks now, with the name of the skill, or null
  // when no job waits for an answer, or it was asked just before or often
  // enough.
  async questionToAsk(): Promise<{ name: string; question: SkillCodingJobQuestion } | null> {
    const row = await this.stores.db
      .prepare(
        `SELECT q.*, j.name FROM skill_coding_job_questions q JOIN skill_coding_jobs j ON j.id = q.skill_coding_job_id
         WHERE j.nui_id = ? AND j.state = 'waiting_owner' AND q.answered_at IS NULL AND q.closed_at IS NULL AND q.asked < ? AND (q.asked_at IS NULL OR q.asked_at <= ?)
         ORDER BY q.created_at DESC LIMIT 1`,
      )
      .bind(this.key, MAX_ASKS, this.stores.now() - ASK_AGAIN_MS)
      .first<QuestionRow & { name: string }>();
    return row && { name: row.name, question: questionOf(row) };
  }

  // Counts that the nui was given the question.
  async markAsked(id: string): Promise<void> {
    await this.stores.db.prepare("UPDATE skill_coding_job_questions SET asked = asked + 1, asked_at = ? WHERE id = ?").bind(this.stores.now(), id).run();
  }

  // Keeps the answer to a question, null when nobody answered, and lets the
  // job go on. False when the job does not wait for it any more. When what
  // runs the job does not hear of it, the job goes on once the time for the
  // answer is over, with the answer that was kept.
  async answer(id: string, answer: string | null): Promise<boolean> {
    const { db, now, runner } = this.stores;
    const row = await db
      .prepare(
        `UPDATE skill_coding_job_questions SET answer = ?1, answered_at = ?2
         WHERE id = ?3 AND answered_at IS NULL AND closed_at IS NULL
           AND EXISTS (SELECT 1 FROM skill_coding_jobs j WHERE j.id = skill_coding_job_id AND j.nui_id = ?4 AND j.state = 'waiting_owner')
         RETURNING skill_coding_job_id, n`,
      )
      .bind(answer, now(), id, this.key)
      .first<{ skill_coding_job_id: string; n: number }>();
    if (!row) return false;
    try {
      await runner.answered(row.skill_coding_job_id, row.n);
    } catch (e) {
      console.warn({ skillCodingJobId: row.skill_coding_job_id, answerEvent: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }
}
