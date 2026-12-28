import { normalizeKana } from "../../aquestalk/normalize";
import type { SkillCodingJobResult } from "./job";

// What a nui tells of a job that ended, at the start of its next reply
// (see respond in llm/reply.ts). The nui needs no change: the notice is a part
// of the speech.

export interface SkillCodingJobNotice {
  id: string;
  text: string;
}

// The speech that tells how the job of the skill `name` (hiragana) ended, or
// null while it goes on.
export function skillCodingJobNoticeText(name: string, result: SkillCodingJobResult): string | null {
  const text = speechOf(name, result);
  return text === null ? null : normalizeKana(text);
}

function speechOf(name: string, result: SkillCodingJobResult): string | null {
  switch (result.kind) {
    case "saved":
      return result.state === "draft"
        ? `そうだ、${name}の/わざが/できたよ。もちぬしさんが/いいよって/いったら/つかえるよ。`
        : `そうだ、${name}の/わざが/できたよ。${name}してって/いってみてね。`;
    case "needs_part":
      return `ごめんね、${name}の/わざわ、ぶひんが/たりなくて/つくれ/なかったよ。`;
    case "submitted":
      return null;
    default:
      return `ごめんね、${name}の/わざわ/つくれ/なかったよ。`;
  }
}

// Keeps the notice of a job, once, if the job ended: in the batch that ends it.
export function skillCodingJobNoticeStatement(db: D1Database, skillCodingJobId: string, text: string, now: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO skill_coding_job_notices (id, nui_id, skill_coding_job_id, text, created_at)
       SELECT ?, nui_id, id, ?, ? FROM skill_coding_jobs WHERE id = ? AND state IN ('done', 'failed', 'needs_part')`,
    )
    .bind(crypto.randomUUID(), text, now, skillCodingJobId);
}
