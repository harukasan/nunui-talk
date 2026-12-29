import type { SkillRunResult } from "../../schema";

// How the skills went on the nui. This is the only file that reads and writes
// skill_runs.

export interface SkillRun {
  // The id of the compiled code that the nui ran, and the skill's name: two
  // skills with the same code have the same id.
  id: string;
  name: string;
  result: SkillRunResult;
  error?: string;
  ms: number;
}

// The runs of a version, for the dashboard.
export interface VersionRuns {
  number: number;
  counts: Record<SkillRunResult, number>;
  // Of the newest runs that had an error, newest first.
  errors: { error: string; ms: number; at: number }[];
}

const MAX_ERRORS = 3;

export class SkillRuns {
  constructor(private readonly db: D1Database) {}

  // Keeps a run of the version that the code is of: of versions with the same
  // code, the active one, or the newest, as SkillTables.versionOfCode. False
  // when the nui has no such skill.
  async keep(deviceId: string, run: SkillRun, now: number): Promise<boolean> {
    const { meta } = await this.db
      .prepare(
        `INSERT INTO skill_runs (version_id, result, error, ms, at)
         SELECT v.id, ?, ?, ?, ? FROM skill_codes c
         JOIN skill_versions v ON v.id = c.version_id JOIN skills s ON s.id = v.skill_id
         WHERE c.id = ? AND s.nui_id = ? AND s.name = ? ORDER BY v.number = s.active_version DESC, v.id DESC LIMIT 1`,
      )
      .bind(run.result, run.error ?? null, run.ms, now, run.id, deviceId, run.name)
      .run();
    return meta.changes > 0;
  }

  // The runs of the versions of a skill that ran, by version.
  async of(skillId: number): Promise<VersionRuns[]> {
    const [counted, failed] = await this.db.batch<Record<string, unknown>>([
      this.db
        .prepare(
          `SELECT v.number, r.result, count(*) AS runs FROM skill_runs r JOIN skill_versions v ON v.id = r.version_id
           WHERE v.skill_id = ? GROUP BY v.number, r.result ORDER BY v.number`,
        )
        .bind(skillId),
      this.db
        .prepare(
          `SELECT number, error, ms, at FROM (
             SELECT v.number, r.error, r.ms, r.at, row_number() OVER (PARTITION BY v.id ORDER BY r.at DESC, r.id DESC) AS nth
             FROM skill_runs r JOIN skill_versions v ON v.id = r.version_id WHERE v.skill_id = ? AND r.error IS NOT NULL
           ) WHERE nth <= ? ORDER BY number, nth`,
        )
        .bind(skillId, MAX_ERRORS),
    ]);
    const versions = new Map<number, VersionRuns>();
    for (const { number, result, runs } of counted.results as { number: number; result: SkillRunResult; runs: number }[]) {
      const version = versions.get(number) ?? { number, counts: { done: 0, error: 0, timeout: 0, stopped: 0 }, errors: [] };
      version.counts[result] = runs;
      versions.set(number, version);
    }
    for (const { number, ...error } of failed.results as { number: number; error: string; ms: number; at: number }[]) {
      versions.get(number)?.errors.push(error);
    }
    return [...versions.values()];
  }
}
