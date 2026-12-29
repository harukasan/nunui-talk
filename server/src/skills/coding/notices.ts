import { normalizeKana } from "../../aquestalk/normalize";
import { type SkillState, USABLE_STATES } from "../store";
import type { SkillCodingJobResult } from "./job";
import { SkillCodingJob, STUCK_SKILL_CODING_JOB_RESULT } from "./states";

// What a nui tells of a job that ended, at the start of its next reply
// (see respond in llm/reply.ts), or by itself when it asks with
// skill.coding_job_notices (ぬいRPC) while the job goes on.

export interface SkillCodingJobNotice {
  id: string;
  text: string;
}

// The notices that the replies to a nui tell. Tests pass a fake.
export interface SkillCodingJobNotices {
  // The notices of the nui's jobs that no reply told yet, oldest first.
  unread(nuiId: string | null): Promise<SkillCodingJobNotice[]>;
  // Marks notices as sent: a frame or a response that had their text went
  // out to the nui.
  sent(ids: string[]): Promise<void>;
  // Whether a job of the nui goes on, so that a notice of it is still to come.
  working(nuiId: string | null): Promise<boolean>;
}

// The most notices that one reply tells: a nui makes one skill at a time.
const MAX_NOTICES = 3;

type UnreadRow = { id: string; name: string; result: string | null; skill_state: SkillState | null };

export function storedSkillCodingJobNotices(db: D1Database, now: () => number = Date.now): SkillCodingJobNotices {
  return {
    async unread(nuiId) {
      // The speech is chosen now, from the skill as it is: its owner may have
      // stopped it, or let a draft be used, since the job saved it.
      const { results } = await db
        .prepare(
          `SELECT n.id, j.name, j.result, s.state AS skill_state
           FROM skill_coding_job_notices n JOIN skill_coding_jobs j ON j.id = n.skill_coding_job_id LEFT JOIN skills s ON s.id = j.skill_id
           WHERE n.nui_id = ? AND n.sent_at IS NULL ORDER BY n.created_at, n.rowid LIMIT ?`,
        )
        // A nui without a client certificate is "", as in the skills.
        .bind(nuiId ?? "", MAX_NOTICES)
        .all<UnreadRow>();
      const notices: SkillCodingJobNotice[] = [];
      for (const row of results) {
        const text = row.result === null ? null : skillCodingJobNoticeText(row.name, JSON.parse(row.result) as SkillCodingJobResult, row.skill_state);
        if (text !== null) notices.push({ id: row.id, text });
      }
      return notices;
    },
    async sent(ids) {
      if (ids.length === 0) return;
      await db
        .prepare(`UPDATE skill_coding_job_notices SET sent_at = ? WHERE id IN (${ids.map(() => "?").join(", ")}) AND sent_at IS NULL`)
        .bind(now(), ...ids)
        .run();
    },
    working: (nuiId) => SkillCodingJob.isOpenFor(db, nuiId ?? "", now()),
  };
}

// The speech that tells how the job of the skill `name` (hiragana) ended, or
// null while it goes on. A saved skill is told as it is now (skillState, null
// when it is gone): only one that a reply can call is offered to be tried.
export function skillCodingJobNoticeText(name: string, result: SkillCodingJobResult, skillState: SkillState | null = null): string | null {
  const text = speechOf(name, result, skillState);
  return text === null ? null : normalizeKana(text);
}

function speechOf(name: string, result: SkillCodingJobResult, skillState: SkillState | null): string | null {
  switch (result.kind) {
    case "saved":
      if (skillState !== null && USABLE_STATES.includes(skillState)) {
        return `そうだ、${name}の/わざが/できたよ。${name}してって/いってみてね。`;
      }
      if (skillState === "draft") return `そうだ、${name}の/わざが/できたよ。もちぬしさんが/いいよって/いったら/つかえるよ。`;
      return `そうだ、${name}の/わざが/できたよ。`;
    case "name_taken":
      return `ごめんね、${name}の/わざわ、おなじ/なまえの/わざが/もう/あって、つくれ/なかったよ。`;
    case "needs_part":
      return `ごめんね、${name}の/わざわ、ぶひんが/たりなくて/つくれ/なかったよ。`;
    case "submitted":
      return null;
    default:
      return `ごめんね、${name}の/わざわ/つくれ/なかったよ。`;
  }
}

// Keeps the notices of the nui's jobs that ended as stuck at `at`, once: in
// the batch that accepts another proposal of the nui, which ends them (see
// accept in skills/proposals.ts).
export function stuckSkillCodingJobNoticesStatement(db: D1Database, nuiId: string, at: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO skill_coding_job_notices (id, nui_id, skill_coding_job_id, created_at)
       SELECT lower(hex(randomblob(16))), nui_id, id, ?1 FROM skill_coding_jobs
       WHERE nui_id = ?2 AND state = 'failed' AND ended_at = ?1 AND result = ?3`,
    )
    .bind(at, nuiId, JSON.stringify(STUCK_SKILL_CODING_JOB_RESULT));
}

// Keeps the notice of a job, once, if the job ended: in the batch that ends
// it. What it says is chosen when a reply reads it.
export function skillCodingJobNoticeStatement(db: D1Database, skillCodingJobId: string, now: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO skill_coding_job_notices (id, nui_id, skill_coding_job_id, created_at)
       SELECT ?, nui_id, id, ? FROM skill_coding_jobs WHERE id = ? AND state IN ('done', 'failed', 'needs_part')`,
    )
    .bind(crypto.randomUUID(), now, skillCodingJobId);
}
