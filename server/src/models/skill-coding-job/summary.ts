import type { SkillRunResult } from "../../schema";

// How the coding jobs went, for the admin page: the newest ones, and all of
// them by the prompt that the coding agent had, to see whether a change of it
// made the skills better.

// The jobs that are counted, the newest first, and those of them that are listed.
const MAX_JOBS = 200;
const LISTED = 20;

export type RunCounts = Record<SkillRunResult, number>;

export interface JobSummary {
  id: string;
  name: string;
  kind: "create" | "repair";
  state: string;
  createdAt: number;
  endedAt: number | null;
  turns: number;
  usd: number;
  // How often the review sent the skill back.
  fixes: number;
  // Of the coding agent and the reviewer, or null when no trace is kept.
  tokens: { input: number; cached: number; output: number; reasoning: number } | null;
  // The prompt of the first turn, or null when no trace is kept.
  promptId: string | null;
  model: string | null;
  // How the version that the job saved went on the nui.
  runs: RunCounts;
}

export interface PromptSummary {
  // Null for the jobs that no trace is kept of.
  promptId: string | null;
  model: string | null;
  // The newest job with the prompt, whose trace shows the text.
  jobId: string;
  // When a job began with it first.
  since: number;
  // The jobs that ended, and those of them that saved a skill.
  jobs: number;
  done: number;
  // Of the jobs that saved a skill, those that the review never sent back.
  passedAtOnce: number;
  // The means of the jobs that ended.
  ms: number;
  turns: number;
  usd: number;
  runs: RunCounts;
}

type Row = {
  id: string;
  name: string;
  kind: "create" | "repair";
  state: string;
  created_at: number;
  ended_at: number | null;
  turns: number;
  usd: number;
  fixes: number;
  input: number | null;
  cached: number | null;
  output: number | null;
  reasoning: number | null;
  prompt_id: string | null;
  model: string | null;
  done: number | null;
  error: number | null;
  timeout: number | null;
  stopped: number | null;
};

const SQL = `
WITH jobs AS (SELECT * FROM skill_coding_jobs ORDER BY created_at DESC, id LIMIT ?)
SELECT j.id, j.name, j.kind, j.state, j.created_at, j.ended_at, j.turns, j.usd,
  (SELECT count(*) FROM skill_coding_job_reviews r WHERE r.skill_coding_job_id = j.id AND r.applied = 1 AND r.verdict = 'fix') AS fixes,
  t.input, t.cached, t.output, t.reasoning, p.prompt_id, p.model, r.done, r.error, r.timeout, r.stopped
FROM jobs j
LEFT JOIN (
  SELECT skill_coding_job_id, sum(input_tokens) AS input, sum(cached_tokens) AS cached, sum(output_tokens) AS output, sum(reasoning_tokens) AS reasoning
  FROM skill_coding_job_traces GROUP BY skill_coding_job_id
) t ON t.skill_coding_job_id = j.id
LEFT JOIN skill_coding_job_traces p ON p.skill_coding_job_id = j.id AND p.role = 'agent' AND p.n = 1
LEFT JOIN skill_versions v ON json_extract(j.result, '$.kind') = 'saved'
  AND v.skill_id = json_extract(j.result, '$.skillId') AND v.number = json_extract(j.result, '$.version')
LEFT JOIN (
  SELECT version_id, sum(result = 'done') AS done, sum(result = 'error') AS error, sum(result = 'timeout') AS timeout, sum(result = 'stopped') AS stopped
  FROM skill_runs GROUP BY version_id
) r ON r.version_id = v.id
ORDER BY j.created_at DESC, j.id`;

export async function skillCodingSummary(db: D1Database): Promise<{ prompts: PromptSummary[]; jobs: JobSummary[] }> {
  const { results } = await db.prepare(SQL).bind(MAX_JOBS).all<Row>();
  const jobs = results.map(
    (row): JobSummary => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      state: row.state,
      createdAt: row.created_at,
      endedAt: row.ended_at,
      turns: row.turns,
      usd: row.usd,
      fixes: row.fixes,
      tokens: row.input === null ? null : { input: row.input, cached: row.cached ?? 0, output: row.output ?? 0, reasoning: row.reasoning ?? 0 },
      promptId: row.prompt_id,
      model: row.model,
      runs: { done: row.done ?? 0, error: row.error ?? 0, timeout: row.timeout ?? 0, stopped: row.stopped ?? 0 },
    }),
  );
  return { prompts: byPrompt(jobs), jobs: jobs.slice(0, LISTED) };
}

// The newest prompt first, as the jobs are.
function byPrompt(jobs: JobSummary[]): PromptSummary[] {
  const groups = new Map<string, JobSummary[]>();
  for (const job of jobs) {
    if (job.endedAt === null) continue;
    const key = `${job.promptId}/${job.model}`;
    groups.set(key, [...(groups.get(key) ?? []), job]);
  }
  return [...groups.values()].map((group) => {
    const sum = (of: (job: JobSummary) => number) => group.reduce((total, job) => total + of(job), 0);
    const saved = group.filter((job) => job.state === "done");
    return {
      promptId: group[0].promptId,
      model: group[0].model,
      jobId: group[0].id,
      since: group[group.length - 1].createdAt,
      jobs: group.length,
      done: saved.length,
      passedAtOnce: saved.filter((job) => job.fixes === 0).length,
      ms: sum((job) => job.endedAt! - job.createdAt) / group.length,
      turns: sum((job) => job.turns) / group.length,
      usd: sum((job) => job.usd) / group.length,
      runs: {
        done: sum((job) => job.runs.done),
        error: sum((job) => job.runs.error),
        timeout: sum((job) => job.runs.timeout),
        stopped: sum((job) => job.runs.stopped),
      },
    };
  });
}
