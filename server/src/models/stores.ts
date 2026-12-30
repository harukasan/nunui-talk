// What the models of a nui read, write and call.
export interface Stores {
  db: D1Database;
  now: () => number;
  runner: SkillCodingJobRunner;
}

// What runs the coding jobs (the Workflow SKILL_CODING_JOB_WORKFLOW).
export interface SkillCodingJobRunner {
  // Hands it a queued job.
  start(skillCodingJobId: string): Promise<void>;
  // Tells it that the question of turn n of a job was answered.
  answered(skillCodingJobId: string, n: number): Promise<void>;
}
