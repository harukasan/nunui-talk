import { SkillCodingJob } from "../skill-coding-job/job";
import { SkillCode } from "./code";
import { fieldsOf, keepSummaries, selectSkills, type SkillRow, SUMMARY, type VersionRow, versionOf } from "./rows";
import { MAX_ERRORS, type RunCount, type RunError, type VersionRuns, versionRuns } from "./runs";
import type { SkillState, SkillVersion, SkillWithVersion } from "./values";
import { OPEN_SKILL_CODING_JOB_SQL, STUCK_SKILL_CODING_JOB_MS } from "../skill-coding-job/values";

// What came of deleting a skill: busy when a coding job makes it again.
export type DeleteResult = "deleted" | "busy" | "not_found";

// A skill of a nui with its active version, as it was read. Each operation
// looks at the skill as it is in the database by then, and gives a new
// instance. NuiSkills finds and saves the skills of a nui.
export class Skill implements SkillWithVersion {
  // Private, so that JSON and comparisons see only the fields.
  readonly #db: D1Database;
  declare readonly id: number;
  declare readonly deviceId: string;
  declare readonly name: string;
  declare readonly state: SkillState;
  declare readonly activeVersion: number;
  declare readonly createdAt: number;
  declare readonly updatedAt: number;
  declare readonly deletedAt: number | null;
  declare readonly version: SkillVersion;

  constructor(db: D1Database, row: SkillRow) {
    this.#db = db;
    Object.assign(this, fieldsOf(row));
  }

  // Every skill of every nui, for the dashboard, with the deleted ones.
  static async all(db: D1Database): Promise<Skill[]> {
    const { results } = await db.prepare(selectSkills("1", "s.nui_id, s.name")).all<SkillRow>();
    return results.map((row) => new Skill(db, row));
  }

  // The skill of the id, whatever its nui, also a deleted one, or null.
  static async find(db: D1Database, id: number): Promise<Skill | null> {
    const row = await db.prepare(selectSkills("s.id = ?", "s.id")).bind(id).first<SkillRow>();
    return row && new Skill(db, row);
  }

  // Its versions, newest first.
  async versions(): Promise<SkillVersion[]> {
    const { results } = await this.#db
      .prepare(
        `SELECT v.*, ${SUMMARY} AS summary FROM skill_versions v JOIN skills s ON s.id = v.skill_id WHERE v.skill_id = ? ORDER BY v.number DESC`,
      )
      .bind(this.id)
      .all<VersionRow>();
    return results.map(versionOf);
  }

  // How its versions that ran went on the nui, by version.
  async runs(): Promise<VersionRuns[]> {
    const [counted, failed] = await this.#db.batch<Record<string, unknown>>([
      this.#db
        .prepare(
          `SELECT v.number, r.result, count(*) AS runs FROM skill_runs r JOIN skill_versions v ON v.id = r.version_id
           WHERE v.skill_id = ? GROUP BY v.number, r.result ORDER BY v.number`,
        )
        .bind(this.id),
      this.#db
        .prepare(
          `SELECT number, error, ms, at FROM (
             SELECT v.number, r.error, r.ms, r.at, row_number() OVER (PARTITION BY v.id ORDER BY r.at DESC, r.id DESC) AS nth
             FROM skill_runs r JOIN skill_versions v ON v.id = r.version_id WHERE v.skill_id = ? AND r.error IS NOT NULL
           ) WHERE nth <= ? ORDER BY number, nth`,
        )
        .bind(this.id, MAX_ERRORS),
    ]);
    return versionRuns(counted.results as RunCount[], failed.results as RunError[]);
  }

  // Null when it is gone.
  async setState(state: SkillState): Promise<Skill | null> {
    return this.changed(
      this.#db.prepare("UPDATE skills SET state = ?, updated_at = ? WHERE id = ?").bind(state, Date.now(), this.id),
    );
  }

  // Makes an earlier version the active one again. Null if there is no such version.
  async rollback(number: number): Promise<Skill | null> {
    return this.changed(
      this.#db
        .prepare(
          `UPDATE skills SET active_version = ?1, updated_at = ?2,
             summary = (SELECT COALESCE(NULLIF(v.summary, ''), skills.summary) FROM skill_versions v WHERE v.skill_id = ?3 AND v.number = ?1)
           WHERE id = ?3 AND EXISTS (SELECT 1 FROM skill_versions WHERE skill_id = ?3 AND number = ?1)`,
        )
        .bind(number, Date.now(), this.id),
      [keepSummaries(this.#db, "id = ?").bind(this.id)],
    );
  }

  // Deletes the skill, which can be restored, unless a coding job makes it
  // again: the job would bring it back. A stuck job does not keep the skill,
  // and ends with it, so that a step of it that still comes saves nothing.
  async delete(): Promise<DeleteResult> {
    const now = Date.now();
    const deleted = this.#db
      .prepare(
        `UPDATE skills SET deleted_at = ?1 WHERE id = ?2 AND deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM skill_coding_jobs j
                           WHERE j.skill_id = ?2 AND j.state IN (${OPEN_SKILL_CODING_JOB_SQL}) AND j.created_at >= ?1 - ?3)`,
      )
      .bind(now, this.id, STUCK_SKILL_CODING_JOB_MS);
    const [{ meta }] = await this.#db.batch([deleted, SkillCodingJob.endWithDeletedStatement(this.#db, this.id, now)]);
    if (meta.changes > 0) return "deleted";
    return (await this.#db.prepare("SELECT 1 FROM skills WHERE id = ? AND deleted_at IS NULL").bind(this.id).first()) ? "busy" : "not_found";
  }

  // Brings a deleted skill back, in the state that it had. Null if there is no
  // such deleted skill.
  async restore(): Promise<Skill | null> {
    return this.changed(this.#db.prepare("UPDATE skills SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL").bind(this.id));
  }

  // The code of its active version as the server compiles it now, compiled and
  // kept the first time that it is asked for: a version saved before Skill.run,
  // or compiled by another PicoRuby, has none yet. source is the version's
  // source as the nui gets it (see skillsRunBy).
  async compiled(source: string): Promise<{ id: string; bytes: number }> {
    const id = await SkillCode.idOf(source);
    const kept = await this.#db
      .prepare("SELECT length(bytes) AS bytes FROM skill_codes WHERE id = ? AND version_id = ?")
      .bind(id, this.version.id)
      .first<{ bytes: number }>();
    if (kept) return { id, bytes: kept.bytes };
    const code = await SkillCode.compile(source);
    if ("error" in code) throw new Error(`the skill did not compile: ${code.error}`);
    await this.#db
      .prepare("INSERT OR IGNORE INTO skill_codes (id, version_id, picoruby, bytes, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(code.id, this.version.id, code.picoruby, code.bytes, Date.now())
      .run();
    return { id: code.id, bytes: code.bytes.length };
  }

  // Runs `before` and `update` in one transaction: the skill as they left it,
  // or null if `update` changed nothing.
  private async changed(update: D1PreparedStatement, before: D1PreparedStatement[] = []): Promise<Skill | null> {
    const read = this.#db.prepare(selectSkills("s.id = ?", "s.id")).bind(this.id);
    const [updated, after] = (await this.#db.batch<SkillRow>([...before, update, read])).slice(-2);
    return updated.meta.changes === 0 ? null : new Skill(this.#db, after.results[0]);
  }
}
