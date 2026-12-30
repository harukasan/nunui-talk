import { NuiSkills } from "../skills/nui-skills";
import type { SkillVersion } from "../skills/values";
import { SkillCodingJob } from "./job";
import { type KeptTrace, tracesOf } from "./traces";
import type { SkillCodingJobHistory, SkillCodingJobRecord } from "./values";

// A coding job as far as it went, for the conversation page of the dashboard
// (views/skill-coding-job.ts).
export interface SkillCodingJobProgress {
  job: SkillCodingJobRecord;
  history: SkillCodingJobHistory;
  traces: KeptTrace[];
  // The version of the skill that the job saved, as it saved it.
  version: SkillVersion | null;
}

// Null if there is no such job.
export async function skillCodingJobProgress(db: D1Database, id: string): Promise<SkillCodingJobProgress | null> {
  // The job first: once it is over, its turns and reviews are all kept.
  const codingJob = new SkillCodingJob(db, id);
  const job = await codingJob.record();
  const history = job && (await codingJob.history());
  if (!history) return null;
  const { result } = job;
  const version = result?.kind === "saved" ? await new NuiSkills(db, job.nuiId).version(job.name, result.version) : null;
  return { job, history, traces: await tracesOf(db, id), version };
}
