import { normalizeKana } from "../../aquestalk/normalize";
import type { SkillCodingJobResult } from "./job";

// What a nui tells of a job that ended, at the start of its next reply
// (see respond in llm/reply.ts). The nui needs no change: the notice is a part
// of the speech.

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
}

// The most notices that one reply tells: a nui makes one skill at a time.
const MAX_NOTICES = 3;

export function storedSkillCodingJobNotices(db: D1Database, now: () => number = Date.now): SkillCodingJobNotices {
  return {
    async unread(nuiId) {
      // A nui without a client certificate is "", as in the skills.
      const { results } = await db
        .prepare("SELECT id, text FROM skill_coding_job_notices WHERE nui_id = ? AND sent_at IS NULL ORDER BY created_at, rowid LIMIT ?")
        .bind(nuiId ?? "", MAX_NOTICES)
        .all<SkillCodingJobNotice>();
      return results;
    },
    async sent(ids) {
      if (ids.length === 0) return;
      await db
        .prepare(`UPDATE skill_coding_job_notices SET sent_at = ? WHERE id IN (${ids.map(() => "?").join(", ")}) AND sent_at IS NULL`)
        .bind(now(), ...ids)
        .run();
    },
  };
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
