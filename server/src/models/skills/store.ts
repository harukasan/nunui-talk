import { toHiragana } from "../../aquestalk/normalize";
import { codeId, compileMrb, PICORUBY_REVISION } from "../../picoruby/compile";
import { OPEN_SKILL_CODING_JOB_SQL, SkillCodingJob, STUCK_SKILL_CODING_JOB_MS } from "../skill-coding-job/job";
import type { SkillArg } from "./args";
import { MAX_USABLE_SKILLS, type Skill, type SkillState, type SkillSummary, type SkillVersion, type SkillWithVersion, USABLE_STATES } from "./skill";

// What a save writes: the skill, and the version that it adds.
export interface SkillInput {
  deviceId: string;
  name: string;
  summary: string;
  source: string;
  args?: SkillArg[];
  seconds: number;
  note?: string | null;
  review?: string | null;
  // The state of a new skill.
  state?: SkillState;
  // The version compiled, kept with it.
  code?: Omit<StoredCode, "versionId" | "seconds">;
}

// A compiled version, by the id that compileMrb gives it.
export interface StoredCode {
  id: string;
  picoruby: string;
  versionId: number;
  bytes: Uint8Array;
  seconds: number;
}

type SkillRow = {
  id: number;
  nui_id: string;
  name: string;
  state: SkillState;
  active_version: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
};

type VersionRow = {
  id: number;
  skill_id: number;
  number: number;
  summary: string;
  source: string;
  args: string | null;
  seconds: number;
  note: string | null;
  review: string | null;
  created_at: number;
};

// The columns of the active version, as withVersions names them.
type VersionColumns = { [K in keyof VersionRow as `v_${K}`]: VersionRow[K] };
type Joined = SkillRow & VersionColumns;

const skill = (row: SkillRow): Skill => ({
  id: row.id,
  deviceId: row.nui_id,
  name: row.name,
  state: row.state,
  activeVersion: row.active_version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  deletedAt: row.deleted_at,
});

const argsOf = (json: string | null) => (json === null ? [] : (JSON.parse(json) as SkillArg[]));

const version = (row: VersionRow): SkillVersion => ({
  id: row.id,
  skillId: row.skill_id,
  number: row.number,
  summary: row.summary,
  source: row.source,
  args: argsOf(row.args),
  seconds: row.seconds,
  note: row.note,
  review: row.review,
  createdAt: row.created_at,
});

// The summary of version v of skill s. The Worker before this one wrote the
// summary to the skill only, and '' to the version: skills.summary stays for
// it until it is gone (see 0006_skill_coding_job_reviews.sql).
const SUMMARY = "COALESCE(NULLIF(v.summary, ''), s.summary)";

// Run before the summary of the skills that match `where` changes: gives the
// versions that the Worker before wrote with '' the summary of the skill,
// which is what it read for them.
const keepSummaries = (db: D1Database, where: string) =>
  db.prepare(
    `UPDATE skill_versions SET summary = (SELECT summary FROM skills WHERE skills.id = skill_versions.skill_id)
     WHERE summary = '' AND skill_id IN (SELECT id FROM skills WHERE ${where})`,
  );

// The skills that match `where`, each with its active version, in one query.
const select = (where: string, order: string) =>
  `SELECT s.*, v.id AS v_id, v.skill_id AS v_skill_id, v.number AS v_number, ${SUMMARY} AS v_summary, v.source AS v_source,
     v.args AS v_args, v.seconds AS v_seconds, v.note AS v_note, v.review AS v_review,
     v.created_at AS v_created_at
   FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
   WHERE ${where} ORDER BY ${order}`;

const withVersion = (row: Joined): SkillWithVersion => ({
  ...skill(row),
  version: version({
    id: row.v_id,
    skill_id: row.v_skill_id,
    number: row.v_number,
    summary: row.v_summary,
    source: row.v_source,
    args: row.v_args,
    seconds: row.v_seconds,
    note: row.v_note,
    review: row.v_review,
    created_at: row.v_created_at,
  }),
});

// What came of deleting a skill: busy when a coding job makes it again.
export type RemoveResult = "removed" | "busy" | "not_found";

// The nui's skill that a name in hiragana means, whatever its state unless it
// was deleted, or null: the skill of that name, or one saved by hand with the
// same name in katakana.
export async function skillNamed(db: D1Database, nuiId: string, name: string): Promise<{ id: number; name: string } | null> {
  const { results } = await db
    .prepare("SELECT id, name FROM skills WHERE nui_id = ? AND deleted_at IS NULL ORDER BY id")
    .bind(nuiId)
    .all<{ id: number; name: string }>();
  return results.find((s) => s.name === name) ?? results.find((s) => toHiragana(s.name) === name) ?? null;
}

// Whether this isolate knows that the skills of the former store are in D1.
let moved = false;

// The one store of the skills, which the routes write to and the pages read.
// Every method first makes sure that the skills are moved from the Durable
// Object that had them (see former.ts).
export function skillStore(env: Env): SkillTables {
  return new SkillTables(async () => {
    if (!moved) await env.SKILLS.getByName("skills").move();
    moved = true;
    return env.DB;
  });
}

export class SkillTables {
  constructor(private readonly db: () => Promise<D1Database>) {}

  // The skills of a nui with their active versions, by name.
  async list(deviceId: string): Promise<SkillWithVersion[]> {
    const db = await this.db();
    const { results } = await db.prepare(select("s.nui_id = ? AND s.deleted_at IS NULL", "s.name")).bind(deviceId).all<Joined>();
    return results.map(withVersion);
  }

  // Every skill of every nui, for the dashboard, with the deleted ones.
  async all(): Promise<SkillWithVersion[]> {
    const { results } = await (await this.db()).prepare(select("1", "s.nui_id, s.name")).all<Joined>();
    return results.map(withVersion);
  }

  async get(deviceId: string, name: string): Promise<SkillWithVersion | null> {
    const db = await this.db();
    const row = await db
      .prepare(select("s.nui_id = ? AND s.name = ? AND s.deleted_at IS NULL", "s.id"))
      .bind(deviceId, name)
      .first<Joined>();
    return row && withVersion(row);
  }

  // The skills that a reply can call, the most recently changed first.
  async usable(deviceId: string, limit: number = MAX_USABLE_SKILLS): Promise<SkillSummary[]> {
    const db = await this.db();
    const { results } = await db
      .prepare(
        `SELECT s.name, ${SUMMARY} AS summary, v.seconds, v.args FROM skills s
         JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
         WHERE s.nui_id = ? AND s.deleted_at IS NULL AND s.state IN (${USABLE_STATES.map(() => "?").join(", ")})
         ORDER BY s.updated_at DESC, s.id DESC LIMIT ?`,
      )
      .bind(deviceId, ...USABLE_STATES, limit)
      .all<{ name: string; summary: string; seconds: number; args: string | null }>();
    return results.map(({ args, ...row }) => (args === null ? row : { ...row, args: argsOf(args) }));
  }

  // The versions of a skill, newest first.
  async versions(skillId: number): Promise<SkillVersion[]> {
    const db = await this.db();
    const { results } = await db
      .prepare(
        `SELECT v.*, ${SUMMARY} AS summary FROM skill_versions v JOIN skills s ON s.id = v.skill_id WHERE v.skill_id = ? ORDER BY v.number DESC`,
      )
      .bind(skillId)
      .all<VersionRow>();
    return results.map(version);
  }

  // Adds a version and makes it the active one. A new skill starts in `state`;
  // a skill that is saved again keeps its state, and is restored if it was
  // deleted. The statements of `also` run
  // in the same transaction, after the save.
  async save(input: SkillInput, also: (db: D1Database) => D1PreparedStatement[] = () => []): Promise<SkillWithVersion> {
    const db = await this.db();
    const now = Date.now();
    const skill = db
      .prepare(
        `INSERT INTO skills (nui_id, name, summary, state, active_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (nui_id, name) DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(input.deviceId, input.name, input.summary, input.state ?? "active", now, now);
    return this.write(db, skill, input, now, also);
  }

  // Saves a skill of a name that the nui does not have yet, as its first
  // version, in `state`. Null when the nui has a skill of that name, whatever
  // its state: a skill that is made new never changes one that is there. A
  // deleted skill does not hold its name: the new one takes its place, and its
  // versions stay before the new one.
  async create(input: SkillInput, also: (db: D1Database) => D1PreparedStatement[] = () => []): Promise<SkillWithVersion | null> {
    const db = await this.db();
    const now = Date.now();
    const taken = await db
      .prepare("SELECT 1 FROM skills WHERE nui_id = ? AND name = ? AND deleted_at IS NULL")
      .bind(input.deviceId, input.name)
      .first();
    if (taken) return null;
    // A skill of the name saved or restored since fails the batch: its name
    // would become NULL, which the column does not take.
    const skill = db
      .prepare(
        `INSERT INTO skills (nui_id, name, summary, state, active_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (nui_id, name) DO UPDATE SET name = CASE WHEN skills.deleted_at IS NULL THEN NULL ELSE skills.name END,
           summary = excluded.summary, state = excluded.state, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(input.deviceId, input.name, input.summary, input.state ?? "active", now, now);
    return this.write(db, skill, input, now, also);
  }

  // Saves the skill that was made again: a new version, which becomes the
  // active one, and the skill goes to `state`, also when it was stopped. The
  // versions before stay, to roll back to.
  async remake(
    input: SkillInput & { state: SkillState },
    also: (db: D1Database) => D1PreparedStatement[] = () => [],
  ): Promise<SkillWithVersion> {
    const db = await this.db();
    const now = Date.now();
    const skill = db
      .prepare(
        `INSERT INTO skills (nui_id, name, summary, state, active_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (nui_id, name) DO UPDATE SET summary = excluded.summary, state = excluded.state, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(input.deviceId, input.name, input.summary, input.state, now, now);
    return this.write(db, skill, input, now, also);
  }

  // Writes the skill with `skill`, then a new version that becomes the active
  // one, and its code. The summary goes to both the skill and the version
  // (see SUMMARY).
  private async write(
    db: D1Database,
    skill: D1PreparedStatement,
    input: SkillInput,
    now: number,
    also: (db: D1Database) => D1PreparedStatement[],
  ): Promise<SkillWithVersion> {
    const { deviceId, name, seconds, code } = input;
    // A batch is one transaction, and the number is made inside it, so two
    // saves at the same time get two numbers. A new skill refers to its first
    // version before that is written.
    const statements = [
      db.prepare("PRAGMA defer_foreign_keys = true"),
      keepSummaries(db, "nui_id = ? AND name = ?").bind(deviceId, name),
      skill,
      db
        .prepare(
          `INSERT INTO skill_versions (skill_id, number, summary, source, args, seconds, note, review, created_at)
           SELECT s.id, (SELECT COALESCE(MAX(number), 0) + 1 FROM skill_versions WHERE skill_id = s.id), ?, ?, ?, ?, ?, ?, ?
           FROM skills s WHERE s.nui_id = ? AND s.name = ?`,
        )
        .bind(input.summary, input.source, input.args?.length ? JSON.stringify(input.args) : null, seconds, input.note ?? null, input.review ?? null, now, deviceId, name),
      db
        .prepare(
          `UPDATE skills SET active_version = (SELECT MAX(number) FROM skill_versions WHERE skill_id = skills.id)
           WHERE nui_id = ? AND name = ?`,
        )
        .bind(deviceId, name),
    ];
    if (code) {
      statements.push(
        db
          .prepare(
            `INSERT INTO skill_codes (id, version_id, picoruby, bytes, created_at)
             SELECT ?, v.id, ?, ?, ?
             FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
             WHERE s.nui_id = ? AND s.name = ?`,
          )
          .bind(code.id, code.picoruby, code.bytes, now, deviceId, name),
      );
    }
    statements.push(...also(db), db.prepare(select("s.nui_id = ? AND s.name = ?", "s.id")).bind(deviceId, name));
    const saved = (await db.batch<Joined>(statements)).at(-1)!;
    return withVersion(saved.results[0]);
  }

  // Null if there is no such skill.
  async setState(skillId: number, state: SkillState): Promise<SkillWithVersion | null> {
    const db = await this.db();
    return this.changed(
      db,
      db.prepare("UPDATE skills SET state = ?, updated_at = ? WHERE id = ?").bind(state, Date.now(), skillId),
      skillId,
    );
  }

  // Makes an earlier version the active one again. Null if there is no such version.
  async rollback(skillId: number, number: number): Promise<SkillWithVersion | null> {
    const db = await this.db();
    return this.changed(
      db,
      db
        .prepare(
          `UPDATE skills SET active_version = ?1, updated_at = ?2,
             summary = (SELECT COALESCE(NULLIF(v.summary, ''), skills.summary) FROM skill_versions v WHERE v.skill_id = ?3 AND v.number = ?1)
           WHERE id = ?3 AND EXISTS (SELECT 1 FROM skill_versions WHERE skill_id = ?3 AND number = ?1)`,
        )
        .bind(number, Date.now(), skillId),
      skillId,
      [keepSummaries(db, "id = ?").bind(skillId)],
    );
  }

  // Deletes a skill, which can be restored, unless a coding job makes it
  // again: the job would bring it back. A stuck job does not keep the skill,
  // and ends with it, so that a step of it that still comes saves nothing.
  async remove(skillId: number): Promise<RemoveResult> {
    const db = await this.db();
    const now = Date.now();
    const deleted = db
      .prepare(
        `UPDATE skills SET deleted_at = ?1 WHERE id = ?2 AND deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM skill_coding_jobs j
                           WHERE j.skill_id = ?2 AND j.state IN (${OPEN_SKILL_CODING_JOB_SQL}) AND j.created_at >= ?1 - ?3)`,
      )
      .bind(now, skillId, STUCK_SKILL_CODING_JOB_MS);
    const [{ meta }] = await db.batch([deleted, SkillCodingJob.endWithDeletedStatement(db, skillId, now)]);
    if (meta.changes > 0) return "removed";
    return (await db.prepare("SELECT 1 FROM skills WHERE id = ? AND deleted_at IS NULL").bind(skillId).first()) ? "busy" : "not_found";
  }

  // Brings a deleted skill back, in the state that it had. Null if there is no
  // such deleted skill.
  async restore(skillId: number): Promise<SkillWithVersion | null> {
    const db = await this.db();
    return this.changed(db, db.prepare("UPDATE skills SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL").bind(skillId), skillId);
  }

  // A compiled code of one of the nui's own skills, by its id.
  async code(deviceId: string, id: string): Promise<StoredCode | null> {
    const db = await this.db();
    const row = await db
      .prepare(
        `SELECT c.id, c.picoruby, c.version_id, c.bytes, v.seconds FROM skill_codes c
         JOIN skill_versions v ON v.id = c.version_id JOIN skills s ON s.id = v.skill_id
         WHERE c.id = ? AND s.nui_id = ? LIMIT 1`,
      )
      .bind(id, deviceId)
      // D1 gives a BLOB as an array of its bytes.
      .first<{ id: string; picoruby: string; version_id: number; bytes: number[]; seconds: number }>();
    if (!row) return null;
    return { id: row.id, picoruby: row.picoruby, versionId: row.version_id, bytes: new Uint8Array(row.bytes), seconds: row.seconds };
  }

  // The version of a skill, by the skill's name, that a compiled code of the
  // nui is of, or null. Two skills may have the same code, so the id alone does
  // not tell the skill. Of versions with the same code, the active one, or the
  // newest.
  async versionOfCode(deviceId: string, name: string, id: string): Promise<SkillVersion | null> {
    const db = await this.db();
    const row = await db
      .prepare(
        `SELECT v.*, ${SUMMARY} AS summary FROM skill_codes c
         JOIN skill_versions v ON v.id = c.version_id JOIN skills s ON s.id = v.skill_id
         WHERE c.id = ? AND s.nui_id = ? AND s.name = ? ORDER BY v.number = s.active_version DESC, v.id DESC LIMIT 1`,
      )
      .bind(id, deviceId, name)
      .first<VersionRow>();
    return row && version(row);
  }

  // A version of a skill by the skill's name, or null, for the dashboard.
  async version(deviceId: string, name: string, number: number): Promise<SkillVersion | null> {
    const db = await this.db();
    const row = await db
      .prepare(
        `SELECT v.*, ${SUMMARY} AS summary FROM skill_versions v JOIN skills s ON s.id = v.skill_id
         WHERE s.nui_id = ? AND s.name = ? AND v.number = ?`,
      )
      .bind(deviceId, name, number)
      .first<VersionRow>();
    return row && version(row);
  }

  // The code of a version as the server compiles it now, compiled and kept
  // the first time that it is asked for: a version saved before Skill.run, or
  // compiled by another PicoRuby, has none yet. source is the version's source
  // as the nui gets it (see skillsRunBy).
  async compiled(versionId: number, source: string): Promise<{ id: string; bytes: number }> {
    const db = await this.db();
    const id = await codeId(source);
    const kept = await db
      .prepare("SELECT length(bytes) AS bytes FROM skill_codes WHERE id = ? AND version_id = ?")
      .bind(id, versionId)
      .first<{ bytes: number }>();
    if (kept) return { id, bytes: kept.bytes };
    const result = await compileMrb(source);
    if (!result.ok) throw new Error(`the skill did not compile: ${result.error}`);
    await db
      .prepare("INSERT OR IGNORE INTO skill_codes (id, version_id, picoruby, bytes, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(result.id, versionId, PICORUBY_REVISION, result.bytes, Date.now())
      .run();
    return { id: result.id, bytes: result.bytes.length };
  }

  // Runs `before` and `update` in one transaction: the skill as they left it,
  // or null if `update` changed nothing.
  private async changed(
    db: D1Database,
    update: D1PreparedStatement,
    skillId: number,
    before: D1PreparedStatement[] = [],
  ): Promise<SkillWithVersion | null> {
    const results = await db.batch<Joined>([...before, update, db.prepare(select("s.id = ?", "s.id")).bind(skillId)]);
    const [updated, read] = results.slice(-2);
    return updated.meta.changes === 0 ? null : withVersion(read.results[0]);
  }
}
