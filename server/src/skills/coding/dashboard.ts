import { OPEN_SKILL_CODING_JOB_STATES } from "./states";

// What the skills page of the dashboard shows of the jobs that make skills,
// and how the owner stops one.

// The most jobs that the list shows, newest first.
export const MAX_SKILL_CODING_JOBS = 50;
// The most characters of each argument and output of a call that the page
// shows; the files are in the working folder.
const MAX_SHOWN = 2000;

export interface SkillCodingJobSummary {
  id: string;
  nuiId: string;
  name: string;
  request: string;
  state: string;
  skillId: number | null;
  turns: number;
  usd: number;
  createdAt: number;
  endedAt: number | null;
  result: unknown;
}

type SkillCodingJobRow = {
  id: string;
  nui_id: string;
  name: string;
  request: string;
  state: string;
  skill_id: number | null;
  turns: number;
  usd: number;
  created_at: number;
  ended_at: number | null;
  result: string | null;
};

const cut = (text: string) => (text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…（${text.length}文字）` : text);

export async function skillCodingJobList(db: D1Database): Promise<SkillCodingJobSummary[]> {
  const { results } = await db
    .prepare("SELECT * FROM skill_coding_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .bind(MAX_SKILL_CODING_JOBS)
    .all<SkillCodingJobRow>();
  return results.map((row) => ({
    id: row.id,
    nuiId: row.nui_id,
    name: row.name,
    request: row.request,
    state: row.state,
    skillId: row.skill_id,
    turns: row.turns,
    usd: row.usd,
    createdAt: row.created_at,
    endedAt: row.ended_at,
    result: row.result === null ? null : JSON.parse(row.result),
  }));
}

export interface SkillCodingJobDetail {
  turns: { n: number; at: number; usd: number; searches: number; calls: { name: string; arguments: string; output: string }[] }[];
  // applied is false for a review that came after the job had ended.
  reviews: { n: number; at: number; usd: number; applied: boolean; review: unknown }[];
  files: { path: string; size: number }[];
}

// The turns, reviews and files of a job, or null if there is no such job.
export async function skillCodingJobDetail(db: D1Database, skillCodingJobId: string): Promise<SkillCodingJobDetail | null> {
  const [job, turns, reviews, files] = await db.batch([
    db.prepare("SELECT id FROM skill_coding_jobs WHERE id = ?").bind(skillCodingJobId),
    db.prepare("SELECT n, at, usd, searches, calls, outputs FROM skill_coding_job_turns WHERE skill_coding_job_id = ? ORDER BY n").bind(skillCodingJobId),
    db.prepare("SELECT n, at, usd, applied, review FROM skill_coding_job_reviews WHERE skill_coding_job_id = ? ORDER BY n").bind(skillCodingJobId),
    db.prepare("SELECT path, length(CAST(content AS BLOB)) AS size FROM skill_coding_job_files WHERE skill_coding_job_id = ? ORDER BY path").bind(skillCodingJobId),
  ]);
  if (job.results.length === 0) return null;
  type Turn = { n: number; at: number; usd: number; searches: number; calls: string; outputs: string };
  type Call = { name: string; arguments: string };
  return {
    turns: (turns.results as Turn[]).map((turn) => {
      const outputs = JSON.parse(turn.outputs) as { output: string }[];
      return {
        n: turn.n,
        at: turn.at,
        usd: turn.usd,
        searches: turn.searches,
        calls: (JSON.parse(turn.calls) as Call[]).map((call, i) => ({
          name: call.name,
          arguments: cut(call.arguments),
          output: cut(outputs[i]?.output ?? ""),
        })),
      };
    }),
    reviews: (reviews.results as { n: number; at: number; usd: number; applied: 0 | 1; review: string }[]).map((r) => ({
      ...r,
      applied: r.applied === 1,
      review: JSON.parse(r.review),
    })),
    files: files.results as { path: string; size: number }[],
  };
}

const OPEN = OPEN_SKILL_CODING_JOB_STATES.map((s) => `'${s}'`).join(", ");

// Stops a job that is not over: its next step does nothing. Returns whether
// it was stopped.
export async function stopSkillCodingJob(db: D1Database, skillCodingJobId: string, now = Date.now()): Promise<boolean> {
  const { meta } = await db
    .prepare(`UPDATE skill_coding_jobs SET state = 'stopped', ended_at = ? WHERE id = ? AND state IN (${OPEN})`)
    .bind(now, skillCodingJobId)
    .run();
  return meta.changes > 0;
}
