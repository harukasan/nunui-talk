import type { CallOutput, Doing, ModelTurn, SkillCodingJobRequest, ToolCall } from "../../jobs/skill-coding/agent";
import { type FileEntry, Workspace } from "./files";
import { skillCodingJobNoticeStatement, skillCodingJobNoticesStatement } from "./notices";
import type { SkillArg } from "../skills/args";
import type { SkillReview } from "../../jobs/skill-coding/review";
import type { Limits } from "../../jobs/skill-coding/steps";
import type { AskedQuestion, NeedsPart, Submitted, ToolResult } from "../../jobs/skill-coding/tools";
import type { KeptCalls, ToolCounts, TurnOutcome } from "../../jobs/skill-coding/turn";

// The coding jobs in D1: this is the only file that reads and writes
// skill_coding_jobs, skill_coding_job_turns, skill_coding_job_calls,
// skill_coding_job_reviews and skill_coding_job_questions, besides the notices (notices.ts), which read the
// job that they tell of, and the acceptance of a proposal (proposals.ts), which
// asks whether the nui has an open job.

// The states of a job that is not over: a nui has one at most.
export const OPEN_SKILL_CODING_JOB_STATES = ["queued", "waiting_owner", "running", "reviewing"] as const;
export type OpenSkillCodingJobState = (typeof OPEN_SKILL_CODING_JOB_STATES)[number];
// The job of a nui that is not over, as its replies may tell of it.
export interface OpenSkillCodingJob {
  // The name of the skill, in hiragana.
  name: string;
  state: OpenSkillCodingJobState;
  // Whether the nui had the skill already, whose version so far stays usable.
  remakes: boolean;
  // When its proposal was accepted.
  createdAt: number;
}
// The same states as a list in SQL, for IN (...).
export const OPEN_SKILL_CODING_JOB_SQL = OPEN_SKILL_CODING_JOB_STATES.map((s) => `'${s}'`).join(", ");
// A job that is not over after this long is taken as stuck, and no longer
// keeps its nui from making another skill: it ends (failed, with
// STUCK_SKILL_CODING_JOB_RESULT) when the nui accepts another proposal.
export const STUCK_SKILL_CODING_JOB_MS = 60 * 60_000;
export const STUCK_SKILL_CODING_JOB_RESULT = { kind: "stuck" } as const satisfies SkillCodingJobResult;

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

// A job as it is kept.
export interface SkillCodingJobRecord {
  id: string;
  nuiId: string;
  // create makes a new skill; repair makes again the skill skillId.
  kind: "create" | "repair";
  name: string;
  request: string;
  state: string;
  skillId: number | null;
  turns: number;
  usd: number;
  createdAt: number;
  endedAt: number | null;
  result: SkillCodingJobResult | null;
  doing: Doing;
}

type JobRow = {
  id: string;
  nui_id: string;
  kind: "create" | "repair";
  name: string;
  request: string;
  state: string;
  skill_id: number | null;
  turns: number;
  usd: number;
  created_at: number;
  ended_at: number | null;
  result: string | null;
  doing: string | null;
};

const recordOf = (row: JobRow): SkillCodingJobRecord => ({
  id: row.id,
  nuiId: row.nui_id,
  kind: row.kind,
  name: row.name,
  request: row.request,
  state: row.state,
  skillId: row.skill_id,
  turns: row.turns,
  usd: row.usd,
  createdAt: row.created_at,
  endedAt: row.ended_at,
  result: row.result === null ? null : (JSON.parse(row.result) as SkillCodingJobResult),
  doing: row.doing === null ? null : (JSON.parse(row.doing) as Doing),
});

// A turn as it is kept.
export interface KeptTurn {
  n: number;
  responseId: string;
  calls: ToolCall[];
  outputs: CallOutput[];
  usd: number;
  outcome: TurnOutcome;
}

type TurnRow = { n: number; response_id: string; calls: string; outputs: string; usd: number; outcome: string };

const turnOf = (row: TurnRow): KeptTurn => ({
  n: row.n,
  responseId: row.response_id,
  calls: JSON.parse(row.calls) as ToolCall[],
  outputs: JSON.parse(row.outputs) as CallOutput[],
  usd: row.usd,
  outcome: JSON.parse(row.outcome) as TurnOutcome,
});

// A question of the coding agent (see questions.ts).
export interface SkillCodingJobQuestion {
  id: string;
  question: string;
  // The one that the agent would take by itself first.
  choices: string[];
  // How often the nui was given it.
  asked: number;
  // Null until it was answered, and also when nobody did.
  answer: string | null;
}

type QuestionRow = { id: string; question: string; choices: string; asked: number; answer: string | null };

const questionOf = (row: QuestionRow): SkillCodingJobQuestion => ({
  id: row.id,
  question: row.question,
  choices: JSON.parse(row.choices) as string[],
  asked: row.asked,
  answer: row.answer,
});

// Review k of a job, to be kept: verdict is null when the reviewer gave none,
// and then content has what it said instead.
export interface ReviewToKeep {
  k: number;
  verdict: SkillReview["verdict"] | null;
  content: SkillReview | { why: string };
  usd: number;
}

// What the dashboard shows of a job, besides its record.
export interface SkillCodingJobHistory {
  turns: { n: number; at: number; usd: number; searches: number; calls: ToolCall[]; outputs: CallOutput[]; outcome: TurnOutcome }[];
  // applied is false for a review that came after the job had ended, and
  // verdict is null when the reviewer gave none.
  reviews: { n: number; at: number; usd: number; applied: boolean; verdict: SkillReview["verdict"] | null; review: unknown }[];
  files: FileEntry[];
}

// One coding job. Each move of its state is one conditional update, in one
// transaction with what is kept with it, so that a step that runs again, a stop
// from the dashboard and the acceptance of another proposal agree on what came
// first: a job that ended keeps its state.
export class SkillCodingJob {
  constructor(
    private readonly db: D1Database,
    readonly id: string,
  ) {}

  // The newest jobs of all nuis.
  static async newest(db: D1Database, limit: number): Promise<SkillCodingJobRecord[]> {
    const { results } = await db
      .prepare("SELECT * FROM skill_coding_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .bind(limit)
      .all<JobRow>();
    return results.map(recordOf);
  }

  // The job of the nui that is not over, nor stuck, or null.
  static async openFor(db: D1Database, nuiId: string, now: number): Promise<OpenSkillCodingJob | null> {
    const row = await db
      .prepare(`SELECT name, state, kind, created_at FROM skill_coding_jobs WHERE nui_id = ? AND state IN (${OPEN_SKILL_CODING_JOB_SQL}) AND created_at >= ? LIMIT 1`)
      .bind(nuiId, now - STUCK_SKILL_CODING_JOB_MS)
      .first<{ name: string; state: OpenSkillCodingJobState; kind: "create" | "repair"; created_at: number }>();
    return row && { name: row.name, state: row.state, remakes: row.kind === "repair", createdAt: row.created_at };
  }

  // The job that the nui's proposal queued, while it is not over, or null.
  static async openForProposal(db: D1Database, nuiId: string, proposalId: string): Promise<{ id: string; name: string } | null> {
    return db
      .prepare(`SELECT id, name FROM skill_coding_jobs WHERE skill_proposal_id = ? AND nui_id = ? AND state IN (${OPEN_SKILL_CODING_JOB_SQL})`)
      .bind(proposalId, nuiId)
      .first<{ id: string; name: string }>();
  }

  // For the batch that deletes a skill, after the statement that does: ends
  // the jobs that were still to make it again, if it was deleted. There is no
  // notice, as the owner no longer wants the skill.
  static endWithDeletedStatement(db: D1Database, skillId: number, at: number): D1PreparedStatement {
    return db
      .prepare(
        `UPDATE skill_coding_jobs SET state = 'failed', ended_at = ?1, result = ?2
         WHERE skill_id = ?3 AND state IN (${OPEN_SKILL_CODING_JOB_SQL})
           AND EXISTS (SELECT 1 FROM skills s WHERE s.id = ?3 AND s.deleted_at IS NOT NULL)`,
      )
      .bind(at, JSON.stringify(STUCK_SKILL_CODING_JOB_RESULT), skillId);
  }

  // For the batch that accepts a proposal at `at`, after the statement that
  // marks it accepted: ends the stuck job of the nui, with its notice, and
  // queues this job, which makes a new skill, or makes again the one that the
  // nui has by the name of the proposal. They do nothing when the proposal was not accepted, or
  // has its job already, as when the batch runs again.
  queueStatements(nuiId: string, proposalId: string, at: number): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          `UPDATE skill_coding_jobs SET state = 'failed', ended_at = ?1, result = ?2
           WHERE nui_id = ?3 AND state IN (${OPEN_SKILL_CODING_JOB_SQL}) AND created_at < ?1 - ?4
             AND EXISTS (SELECT 1 FROM skill_proposals p WHERE p.id = ?5 AND p.nui_id = ?3 AND p.accepted_at = ?1)
             AND NOT EXISTS (SELECT 1 FROM skill_coding_jobs j WHERE j.skill_proposal_id = ?5)`,
        )
        .bind(at, JSON.stringify(STUCK_SKILL_CODING_JOB_RESULT), nuiId, STUCK_SKILL_CODING_JOB_MS, proposalId),
      skillCodingJobNoticesStatement(this.db, nuiId, STUCK_SKILL_CODING_JOB_RESULT, at),
      this.db
        .prepare(
          `INSERT INTO skill_coding_jobs (id, nui_id, skill_proposal_id, kind, state, name, request, skill_id, created_at)
           SELECT ?1, p.nui_id, p.id, CASE WHEN s.id IS NULL THEN 'create' ELSE 'repair' END, 'queued', p.name, p.request, s.id, ?2
           FROM skill_proposals p LEFT JOIN skills s ON s.nui_id = p.nui_id AND s.name = p.name AND s.deleted_at IS NULL
           WHERE p.id = ?3 AND p.nui_id = ?4 AND p.accepted_at = ?2
             AND NOT EXISTS (SELECT 1 FROM skill_coding_jobs j WHERE j.skill_proposal_id = p.id)`,
        )
        .bind(this.id, at, proposalId, nuiId),
      ...Workspace.remakeStatements(this.db, this.id, at),
    ];
  }

  // The job as it is kept, or null when there is none: a read for the end of
  // a batch that queued it, or by itself (record).
  recordStatement(): D1PreparedStatement {
    return this.db.prepare("SELECT * FROM skill_coding_jobs WHERE id = ?").bind(this.id);
  }

  static recordIn(result: D1Result): SkillCodingJobRecord | null {
    const row = (result.results as JobRow[])[0];
    return row ? recordOf(row) : null;
  }

  async record(): Promise<SkillCodingJobRecord | null> {
    const row = await this.recordStatement().first<JobRow>();
    return row && recordOf(row);
  }

  // Whether the job is in the state now. A step that sends requests out asks
  // it before each of them, as the job may be stopped, or taken as stuck,
  // while the step runs.
  async isIn(state: OpenSkillCodingJobState): Promise<boolean> {
    const row = await this.db.prepare("SELECT 1 FROM skill_coding_jobs WHERE id = ? AND state = ?").bind(this.id, state).first();
    return row !== null;
  }

  // What the coding agent is asked, while the job runs; null when it is not
  // running.
  async running(): Promise<SkillCodingJobRequest | null> {
    const row = await this.db
      .prepare(
        `SELECT j.id, j.name, j.request, j.kind, v.args FROM skill_coding_jobs j
         LEFT JOIN skills s ON s.id = j.skill_id LEFT JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
         WHERE j.id = ? AND j.state = 'running'`,
      )
      .bind(this.id)
      .first<{ id: string; name: string; request: string; kind: SkillCodingJobRecord["kind"]; args: string | null }>();
    if (!row) return null;
    const args = row.args === null ? {} : { args: JSON.parse(row.args) as SkillArg[] };
    return { id: row.id, name: row.name, request: row.request, remakes: row.kind === "repair", ...args };
  }

  // The job and the skill that it submitted, while it is in review; null when
  // it is not.
  async inReview(): Promise<{ job: SkillCodingJobRecord; submitted: Submitted } | null> {
    const job = await this.record();
    return job?.state === "reviewing" && job.result?.kind === "submitted" ? { job, submitted: job.result } : null;
  }

  // The turns, reviews and files of the job, or null if there is no such job.
  async history(): Promise<SkillCodingJobHistory | null> {
    const [job, turns, reviews, files] = await this.db.batch([
      this.db.prepare("SELECT id FROM skill_coding_jobs WHERE id = ?").bind(this.id),
      this.db.prepare("SELECT n, at, usd, searches, calls, outputs, outcome FROM skill_coding_job_turns WHERE skill_coding_job_id = ? ORDER BY n").bind(this.id),
      this.db.prepare("SELECT n, at, usd, applied, verdict, review FROM skill_coding_job_reviews WHERE skill_coding_job_id = ? ORDER BY n").bind(this.id),
      Workspace.listStatement(this.db, this.id),
    ]);
    if (job.results.length === 0) return null;
    type Turn = { n: number; at: number; usd: number; searches: number; calls: string; outputs: string; outcome: string };
    type Review = { n: number; at: number; usd: number; applied: 0 | 1; verdict: SkillReview["verdict"] | null; review: string };
    return {
      turns: (turns.results as Turn[]).map((turn) => ({
        ...turn,
        calls: JSON.parse(turn.calls) as ToolCall[],
        outputs: JSON.parse(turn.outputs) as CallOutput[],
        outcome: JSON.parse(turn.outcome) as TurnOutcome,
      })),
      reviews: (reviews.results as Review[]).map((r) => ({ ...r, applied: r.applied === 1, review: JSON.parse(r.review) as unknown })),
      files: files.results as FileEntry[],
    };
  }

  // The moves of the state.

  // queued → running. True when this call began the job.
  async begin(): Promise<boolean> {
    const { meta } = await this.db.prepare("UPDATE skill_coding_jobs SET state = 'running' WHERE id = ? AND state = 'queued'").bind(this.id).run();
    return meta.changes > 0;
  }

  // queued → failed, when what runs the job may not have taken it. True when
  // this call failed the job; false when it had begun or ended already: a
  // Workflow may begin the job before the acceptance hears that it was made.
  async failIfQueued(error: string, now: number): Promise<boolean> {
    const { meta } = await this.db
      .prepare("UPDATE skill_coding_jobs SET state = 'failed', ended_at = ?, result = ? WHERE id = ? AND state = 'queued'")
      .bind(now, JSON.stringify({ kind: "error", error: error.slice(0, 500) }), this.id)
      .run();
    return meta.changes > 0;
  }

  // running → reviewing, with the skill that waits for the review.
  async submit(submitted: Submitted): Promise<void> {
    await this.db
      .prepare(
        `UPDATE skill_coding_jobs SET state = 'reviewing', result = ?, ended_at = NULL
         WHERE id = ? AND state IN ('queued', 'running', 'reviewing')`,
      )
      .bind(JSON.stringify(submitted), this.id)
      .run();
  }

  // running → waiting_owner, with the question of turn n. Does nothing when it
  // runs again: also once the job goes on from the question. Returns whether the job
  // waits.
  async ask(n: number, { question, choices }: AskedQuestion, now: number): Promise<boolean> {
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO skill_coding_job_questions (id, skill_coding_job_id, n, question, choices, created_at)
           SELECT ?1, id, ?2, ?3, ?4, ?5 FROM skill_coding_jobs WHERE id = ?6 AND state = 'running'
           ON CONFLICT (skill_coding_job_id, n) DO NOTHING`,
        )
        .bind(crypto.randomUUID(), n, question, JSON.stringify(choices), now, this.id),
      this.db
        .prepare(
          `UPDATE skill_coding_jobs SET state = 'waiting_owner' WHERE id = ?1 AND state = 'running'
             AND EXISTS (SELECT 1 FROM skill_coding_job_questions WHERE skill_coding_job_id = ?1 AND n = ?2 AND closed_at IS NULL)`,
        )
        .bind(this.id, n),
    ]);
    return this.isIn("waiting_owner");
  }

  // Ends the wait for the answer to the question of turn n, which nobody can
  // answer from now on, and returns it, or null when there is none.
  async closeQuestion(n: number, now: number): Promise<SkillCodingJobQuestion | null> {
    const results = await this.db.batch([
      this.db
        .prepare("UPDATE skill_coding_job_questions SET closed_at = ? WHERE skill_coding_job_id = ? AND n = ? AND closed_at IS NULL")
        .bind(now, this.id, n),
      this.db.prepare("SELECT * FROM skill_coding_job_questions WHERE skill_coding_job_id = ? AND n = ?").bind(this.id, n),
    ]);
    const row = (results[1].results as QuestionRow[])[0];
    return row ? questionOf(row) : null;
  }

  // waiting_owner → running: the coding agent reads the answer in `outputs`,
  // which take the place of those of turn n. Returns whether the job runs: also
  // when this ran before.
  async goOn({ n, outputs }: Pick<KeptTurn, "n" | "outputs">): Promise<boolean> {
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE skill_coding_job_turns SET outputs = ?1 WHERE skill_coding_job_id = ?2 AND n = ?3
             AND EXISTS (SELECT 1 FROM skill_coding_jobs WHERE id = ?2 AND state = 'waiting_owner')`,
        )
        .bind(JSON.stringify(outputs), this.id, n),
      this.db.prepare("UPDATE skill_coding_jobs SET state = 'running' WHERE id = ? AND state = 'waiting_owner'").bind(this.id),
    ]);
    return this.isIn("running");
  }

  // Ends a running job, one in review or that waits for an answer, or a queued
  // one that failed to begin,
  // for a missing part, a limit or an error, and the nui tells of it.
  async end(result: Extract<SkillCodingJobResult, { kind: "needs_part" | "limit" | "error" }>, now: number): Promise<void> {
    await this.db.batch([
      this.db
        .prepare("UPDATE skill_coding_jobs SET state = ?, result = ?, ended_at = ? WHERE id = ? AND state IN ('queued', 'waiting_owner', 'running', 'reviewing')")
        .bind(result.kind === "needs_part" ? "needs_part" : "failed", JSON.stringify(result), now, this.id),
      skillCodingJobNoticeStatement(this.db, this.id, now),
    ]);
  }

  // Stops a job that is not over, for its owner: its next step does nothing,
  // and the nui does not tell of it. Returns whether it was stopped.
  async stop(now = Date.now()): Promise<boolean> {
    const { meta } = await this.db
      .prepare(`UPDATE skill_coding_jobs SET state = 'stopped', ended_at = ? WHERE id = ? AND state IN (${OPEN_SKILL_CODING_JOB_SQL})`)
      .bind(now, this.id)
      .run();
    return meta.changes > 0;
  }

  // What the coding agent is at, for the dashboard. show does not wait: the
  // moments are written one after another, and settled waits for the last, so
  // that none comes late. The job does not need them: one that cannot be
  // written is only logged.
  showDoing(): { show: (doing: Doing) => void; settled: () => Promise<void> } {
    let last: string | null | undefined;
    let written = Promise.resolve();
    const write = async (doing: string | null) => {
      try {
        await this.db.prepare("UPDATE skill_coding_jobs SET doing = ? WHERE id = ?").bind(doing, this.id).run();
      } catch (e) {
        console.warn({ skillCodingJobId: this.id, doingNotShown: e instanceof Error ? e.message : String(e) });
      }
    };
    return {
      show: (doing) => {
        const next = doing && JSON.stringify({ name: doing.name, arguments: doing.arguments });
        if (next === last) return;
        last = next;
        written = written.then(() => write(next));
      },
      settled: () => written,
    };
  }

  // The questions.

  // The question that the nui asks next: its job waits for the answer, and it
  // was given to the nui less than `asks` times, the last time by `before`.
  static async questionToAsk(
    db: D1Database,
    nuiId: string,
    { asks, before }: { asks: number; before: number },
  ): Promise<{ name: string; question: SkillCodingJobQuestion } | null> {
    const row = await db
      .prepare(
        `SELECT q.*, j.name FROM skill_coding_job_questions q JOIN skill_coding_jobs j ON j.id = q.skill_coding_job_id
         WHERE j.nui_id = ? AND j.state = 'waiting_owner' AND q.answered_at IS NULL AND q.closed_at IS NULL AND q.asked < ? AND (q.asked_at IS NULL OR q.asked_at <= ?)
         ORDER BY q.created_at DESC LIMIT 1`,
      )
      .bind(nuiId, asks, before)
      .first<QuestionRow & { name: string }>();
    return row && { name: row.name, question: questionOf(row) };
  }

  static async questionAsked(db: D1Database, id: string, now: number): Promise<void> {
    await db.prepare("UPDATE skill_coding_job_questions SET asked = asked + 1, asked_at = ? WHERE id = ?").bind(now, id).run();
  }

  // Keeps the answer to a question of the nui, null when nobody answered.
  // Returns the job and the turn that asked, or null when the job does not
  // wait for it any more.
  static async answerQuestion(
    db: D1Database,
    nuiId: string,
    id: string,
    answer: string | null,
    now: number,
  ): Promise<{ skillCodingJobId: string; n: number } | null> {
    const row = await db
      .prepare(
        `UPDATE skill_coding_job_questions SET answer = ?1, answered_at = ?2
         WHERE id = ?3 AND answered_at IS NULL AND closed_at IS NULL
           AND EXISTS (SELECT 1 FROM skill_coding_jobs j WHERE j.id = skill_coding_job_id AND j.nui_id = ?4 AND j.state = 'waiting_owner')
         RETURNING skill_coding_job_id, n`,
      )
      .bind(answer, now, id, nuiId)
      .first<{ skill_coding_job_id: string; n: number }>();
    return row && { skillCodingJobId: row.skill_coding_job_id, n: row.n };
  }

  // The questions that are over, oldest first.
  async answeredQuestions(): Promise<SkillCodingJobQuestion[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM skill_coding_job_questions WHERE skill_coding_job_id = ? AND closed_at IS NOT NULL ORDER BY n")
      .bind(this.id)
      .all<QuestionRow>();
    return results.map(questionOf);
  }

  // Whether the job, made at createdAt, went on for longer than ms, besides
  // the time that it waited for answers.
  async wentOnFor(ms: number, createdAt: number, now: number): Promise<boolean> {
    if (now - createdAt <= ms) return false;
    const row = await this.db
      .prepare("SELECT COALESCE(SUM(closed_at - created_at), 0) AS waited FROM skill_coding_job_questions WHERE skill_coding_job_id = ? AND closed_at IS NOT NULL")
      .bind(this.id)
      .first<{ waited: number }>();
    return now - createdAt - (row?.waited ?? 0) > ms;
  }

  // The turns.

  async turn(n: number): Promise<KeptTurn | null> {
    const row = await this.db.prepare("SELECT * FROM skill_coding_job_turns WHERE skill_coding_job_id = ? AND n = ?").bind(this.id, n).first<TurnRow>();
    return row && turnOf(row);
  }

  async lastTurn(): Promise<KeptTurn | null> {
    const row = await this.db
      .prepare("SELECT * FROM skill_coding_job_turns WHERE skill_coding_job_id = ? ORDER BY n DESC LIMIT 1")
      .bind(this.id)
      .first<TurnRow>();
    return row && turnOf(row);
  }

  // How often the job ran the simulator, fetched a page and searched the web
  // in the turns kept so far, and how many questions it asked.
  async used(): Promise<ToolCounts & { searches: number; questions: number }> {
    const row = await this.db
      .prepare(
        `SELECT COALESCE(SUM(simulations), 0) AS simulations, COALESCE(SUM(fetches), 0) AS fetches, COALESCE(SUM(searches), 0) AS searches,
           (SELECT COUNT(*) FROM skill_coding_job_questions WHERE skill_coding_job_id = ?1) AS questions
         FROM skill_coding_job_turns WHERE skill_coding_job_id = ?1`,
      )
      .bind(this.id)
      .first<ToolCounts & { searches: number; questions: number }>();
    return { simulations: row?.simulations ?? 0, fetches: row?.fetches ?? 0, searches: row?.searches ?? 0, questions: row?.questions ?? 0 };
  }

  // Keeps turn n: the response of the LLM, and what its calls returned and
  // came to. The files that the calls changed are kept with it, so that a turn
  // that runs again does not change them twice. The calls kept for a run again
  // (callsOf) are no longer needed.
  async keepTurn(
    n: number,
    response: ModelTurn,
    { outputs, outcome, ran }: { outputs: CallOutput[]; outcome: TurnOutcome; ran: ToolCounts },
    files: Workspace,
    now: number,
  ): Promise<void> {
    await this.db.batch([
      ...files.statements(),
      this.db.prepare("DELETE FROM skill_coding_job_calls WHERE skill_coding_job_id = ? AND n = ?").bind(this.id, n),
      this.db
        .prepare(
          `INSERT OR REPLACE INTO skill_coding_job_turns (skill_coding_job_id, n, response_id, calls, outputs, usd, outcome, simulations, fetches, searches, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          this.id,
          n,
          response.id,
          JSON.stringify(response.calls),
          JSON.stringify(outputs),
          response.usd,
          JSON.stringify(outcome),
          ran.simulations,
          ran.fetches,
          response.searches,
          now,
        ),
      this.db.prepare("UPDATE skill_coding_jobs SET turns = ?, doing = NULL WHERE id = ?").bind(n, this.id),
      this.costStatement(),
    ]);
  }

  // The calls of turn n that sent requests out, kept as soon as each ran,
  // until the turn is kept.
  async callsOf(n: number, now: () => number): Promise<KeptCalls> {
    const { results } = await this.db
      .prepare("SELECT call_id, result FROM skill_coding_job_calls WHERE skill_coding_job_id = ? AND n = ?")
      .bind(this.id, n)
      .all<{ call_id: string; result: string }>();
    const ran = new Map<string, ToolResult>();
    for (const row of results) ran.set(row.call_id, JSON.parse(row.result) as ToolResult);
    return {
      get: (callId) => ran.get(callId),
      keep: async (callId, result) => {
        await this.db
          .prepare("INSERT OR REPLACE INTO skill_coding_job_calls (skill_coding_job_id, n, call_id, result, at) VALUES (?, ?, ?, ?, ?)")
          .bind(this.id, n, callId, JSON.stringify(result), now())
          .run();
        ran.set(callId, result);
      },
    };
  }

  // The reviews. Each is kept once, with what it cost, also when the job ended
  // while the reviewer read it: then its verdict is not used (applied is 0).

  async review(k: number): Promise<{ verdict: SkillReview["verdict"] | null; applied: boolean } | null> {
    const row = await this.db
      .prepare("SELECT verdict, applied FROM skill_coding_job_reviews WHERE skill_coding_job_id = ? AND n = ?")
      .bind(this.id, k)
      .first<{ verdict: SkillReview["verdict"] | null; applied: 0 | 1 }>();
    return row && { verdict: row.verdict, applied: row.applied === 1 };
  }

  // Keeps a review of a job that ended: the job keeps its state, and only the
  // cost of the review is added to it.
  async keepReview(review: ReviewToKeep, now: number): Promise<void> {
    await this.db.batch([this.reviewStatement(review, now), this.costStatement()]);
  }

  // reviewing → failed, with the review that ended the job.
  async failReview(review: ReviewToKeep, result: Extract<SkillCodingJobResult, { kind: "review" | "no_verdict" | "name_taken" }>, now: number): Promise<void> {
    await this.db.batch([
      this.reviewStatement(review, now),
      this.costStatement(),
      this.db
        .prepare("UPDATE skill_coding_jobs SET state = 'failed', result = ?, ended_at = ? WHERE id = ? AND state = 'reviewing'")
        .bind(JSON.stringify(result), now, this.id),
      skillCodingJobNoticeStatement(this.db, this.id, now),
    ]);
  }

  // reviewing → running, with the review that asks for fixes: the coding agent
  // reads them in `outputs`, which take the place of those of turn n. False
  // when the job ended in the meantime: then the turn is not changed.
  async sendBack(review: ReviewToKeep, { n, outputs }: Pick<KeptTurn, "n" | "outputs">, now: number): Promise<boolean> {
    const results = await this.db.batch([
      this.reviewStatement(review, now),
      this.costStatement(),
      this.db
        .prepare(
          `UPDATE skill_coding_job_turns SET outputs = ?1 WHERE skill_coding_job_id = ?2 AND n = ?3
             AND EXISTS (SELECT 1 FROM skill_coding_jobs WHERE id = ?2 AND state = 'reviewing')`,
        )
        .bind(JSON.stringify(outputs), this.id, n),
      this.db.prepare("UPDATE skill_coding_jobs SET state = 'running' WHERE id = ? AND state = 'reviewing'").bind(this.id),
    ]);
    return results[3].meta.changes > 0;
  }

  // reviewing → done, with the review that passed: for the batch that makes
  // the skill `name` of the nui
  // (SkillTables.create), or makes it again (SkillTables.remake), after the statements that
  // write it. A job that is no longer in review, such as one stopped, or ended
  // as stuck, since the review was asked for, fails the transaction, so that
  // the skill is not saved.
  doneStatements(review: ReviewToKeep, { nuiId, name, state }: { nuiId: string; name: string; state: "trial" | "draft" }, now: number): D1PreparedStatement[] {
    return [
      this.db
        // The NOT NULL of applied fails the transaction.
        .prepare(
          `INSERT INTO skill_coding_job_reviews (skill_coding_job_id, n, verdict, review, applied, usd, at)
           VALUES (?1, ?2, ?3, ?4, CASE WHEN (SELECT state FROM skill_coding_jobs WHERE id = ?1) = 'reviewing' THEN 1 END, ?5, ?6)`,
        )
        .bind(this.id, review.k, review.verdict, JSON.stringify(review.content), review.usd, now),
      this.costStatement(),
      this.db
        .prepare(
          `UPDATE skill_coding_jobs SET state = 'done',
             skill_id = (SELECT id FROM skills WHERE nui_id = ?1 AND name = ?2),
             result = (SELECT json_object('kind', 'saved', 'skillId', id, 'version', active_version, 'state', ?3)
                       FROM skills WHERE nui_id = ?1 AND name = ?2),
             ended_at = ?4
           WHERE id = ?5 AND state = 'reviewing'`,
        )
        .bind(nuiId, name, state, now, this.id),
      skillCodingJobNoticeStatement(this.db, this.id, now),
    ];
  }

  // A review kept already stays as it is: a save that was committed, though
  // its answer was lost, keeps the review that it applied.
  private reviewStatement(review: ReviewToKeep, now: number): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO skill_coding_job_reviews (skill_coding_job_id, n, verdict, review, applied, usd, at)
         VALUES (?1, ?2, ?3, ?4, CASE WHEN (SELECT state FROM skill_coding_jobs WHERE id = ?1) = 'reviewing' THEN 1 ELSE 0 END, ?5, ?6)
         ON CONFLICT (skill_coding_job_id, n) DO NOTHING`,
      )
      .bind(this.id, review.k, review.verdict, JSON.stringify(review.content), review.usd, now);
  }

  // What the job cost: all its turns and reviews.
  private costStatement(): D1PreparedStatement {
    return this.db
      .prepare(
        `UPDATE skill_coding_jobs SET usd = (SELECT COALESCE(SUM(usd), 0) FROM skill_coding_job_turns WHERE skill_coding_job_id = ?1)
                                + (SELECT COALESCE(SUM(usd), 0) FROM skill_coding_job_reviews WHERE skill_coding_job_id = ?1)
         WHERE id = ?1`,
      )
      .bind(this.id);
  }
}
