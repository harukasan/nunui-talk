import { normalizeKana } from "../../aquestalk/normalize";
import type { SkillState } from "../skills/values";
import type { SkillCodingJobResult } from "./values";

// What a nui tells of a job that ended, at the start of its next reply
// (see respond in models/reply/reply.ts), or by itself when it asks with
// skill.coding_job_news (ぬいRPC) while the job goes on.

export interface SkillCodingJobNotice {
  id: string;
  text: string;
}

// The most notices that one reply tells: a nui makes one skill at a time.
export const MAX_NOTICES = 3;

// The speech that tells how the job of the skill `name` (hiragana) ended, or
// null while it goes on. A saved skill is told as it is now (skillState, null
// when it is gone): a draft waits for its owner's word.
export function skillCodingJobNoticeText(name: string, result: SkillCodingJobResult, skillState: SkillState | null = null): string | null {
  const text = speechOf(name, result, skillState);
  return text === null ? null : normalizeKana(text);
}

function speechOf(name: string, result: SkillCodingJobResult, skillState: SkillState | null): string | null {
  switch (result.kind) {
    case "saved":
      if (skillState === "draft") return `${name}の/わざが/できたよ。もちぬしさんが/いいよって/いったら/つかえるよ。`;
      return `${name}の/わざが/できたよ。`;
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

// Keeps the notices of the nui's jobs that failed with `result` at `at`, once:
// in the batch that ends them (see queueStatements in job.ts).
export function skillCodingJobNoticesStatement(db: D1Database, nuiId: string, result: SkillCodingJobResult, at: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO skill_coding_job_notices (id, nui_id, skill_coding_job_id, created_at)
       SELECT lower(hex(randomblob(16))), nui_id, id, ?1 FROM skill_coding_jobs
       WHERE nui_id = ?2 AND state = 'failed' AND ended_at = ?1 AND result = ?3`,
    )
    .bind(at, nuiId, JSON.stringify(result));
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
