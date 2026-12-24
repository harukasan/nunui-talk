import { DurableObject } from "cloudflare:workers";

// わざ: code that a nui keeps by name and runs when it is asked to, written
// by hand in the dashboard for now. Each nui has its own; device_id is the
// name in the certificate of the nui that made it (see auth.ts; "" without
// mTLS), and stays its maker if skills come to be shared.

// draft is not used yet; trial and active can be called from a reply.
export const SKILL_STATES = ["draft", "trial", "active", "stopped"] as const;
export type SkillState = (typeof SKILL_STATES)[number];

export interface Skill {
  id: number;
  deviceId: string;
  name: string;
  // One line of what it is for, which the LLM reads.
  summary: string;
  state: SkillState;
  // The number of the version that runs.
  activeVersion: number;
  createdAt: number;
  updatedAt: number;
}

export interface SkillVersion {
  id: number;
  skillId: number;
  number: number;
  source: string;
  seconds: number;
  // The names of the device API it uses, as a record only.
  needs: string[];
  // How the review judged it, as JSON text (a later stage), or null.
  review: string | null;
  note: string | null;
  createdAt: number;
}

export type SkillWithVersion = Skill & { version: SkillVersion };

// What the LLM reads of a skill.
export interface SkillSummary {
  name: string;
  summary: string;
}

// The states that a reply can call.
export const USABLE_STATES: readonly SkillState[] = ["trial", "active"];

// The most skills the LLM reads in each reply.
export const MAX_USABLE_SKILLS = 30;

// A compiled version, by the id that compileMrb gives it.
export interface StoredCode {
  id: string;
  picoruby: string;
  versionId: number;
  bytes: Uint8Array;
  seconds: number;
}

// The one store of the skills, which the routes write to and the pages read.
export function skillStore(env: Env) {
  return env.SKILLS.getByName("skills");
}

type SkillRow = {
  id: number;
  device_id: string;
  name: string;
  summary: string;
  state: SkillState;
  active_version: number;
  created_at: number;
  updated_at: number;
};

type VersionRow = {
  id: number;
  skill_id: number;
  number: number;
  source: string;
  seconds: number;
  needs: string;
  review: string | null;
  note: string | null;
  created_at: number;
};

// The columns of the active version, as withVersions names them.
type VersionColumns = { [K in keyof VersionRow as `v_${K}`]: VersionRow[K] };

const skill = (row: SkillRow): Skill => ({
  id: row.id,
  deviceId: row.device_id,
  name: row.name,
  summary: row.summary,
  state: row.state,
  activeVersion: row.active_version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const version = (row: VersionRow): SkillVersion => ({
  id: row.id,
  skillId: row.skill_id,
  number: row.number,
  source: row.source,
  seconds: row.seconds,
  needs: JSON.parse(row.needs) as string[],
  review: row.review,
  note: row.note,
  createdAt: row.created_at,
});

// Keeps the skills and all their versions, so that one can be rolled back.
export class SkillStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS skills (
      id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, name TEXT NOT NULL,
      summary TEXT NOT NULL, state TEXT NOT NULL, active_version INTEGER NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (device_id, name))`);
    sql.exec(`CREATE TABLE IF NOT EXISTS skill_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, skill_id INTEGER NOT NULL, number INTEGER NOT NULL,
      source TEXT NOT NULL, seconds INTEGER NOT NULL, needs TEXT NOT NULL, review TEXT, note TEXT,
      created_at INTEGER NOT NULL, UNIQUE (skill_id, number))`);
    // The working folder of the builder (a later stage).
    sql.exec(`CREATE TABLE IF NOT EXISTS skill_files (
      skill_id INTEGER NOT NULL, path TEXT NOT NULL, content TEXT NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (skill_id, path))`);
    // The compiled mrb of the versions, by id (a later stage). Two versions
    // with the same code have the same id, each in its own row, so that a nui
    // gets only the code of its own skills.
    sql.exec(`CREATE TABLE IF NOT EXISTS codes (
      id TEXT NOT NULL, picoruby TEXT NOT NULL, version_id INTEGER NOT NULL, bytes BLOB NOT NULL,
      seconds INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (id, version_id))`);
  }

  // The skills of a nui with their active versions, by name.
  list(deviceId: string): SkillWithVersion[] {
    return this.withVersions("s.device_id = ?", "s.name", deviceId);
  }

  // Every skill of every nui, for the dashboard.
  all(): SkillWithVersion[] {
    return this.withVersions("1", "s.device_id, s.name");
  }

  get(deviceId: string, name: string): SkillWithVersion | null {
    return this.withVersions("s.device_id = ? AND s.name = ?", "s.id", deviceId, name)[0] ?? null;
  }

  // The skills that a reply can call, the most recently changed first.
  usable(deviceId: string, limit: number = MAX_USABLE_SKILLS): SkillSummary[] {
    return this.ctx.storage.sql
      .exec<{ name: string; summary: string }>(
        `SELECT name, summary FROM skills WHERE device_id = ? AND state IN (${USABLE_STATES.map(() => "?").join(", ")})
         ORDER BY updated_at DESC, id DESC LIMIT ?`,
        deviceId,
        ...USABLE_STATES,
        limit,
      )
      .toArray();
  }

  // The versions of a skill, newest first.
  versions(skillId: number): SkillVersion[] {
    return this.ctx.storage.sql
      .exec<VersionRow>("SELECT * FROM skill_versions WHERE skill_id = ? ORDER BY number DESC", skillId)
      .toArray()
      .map(version);
  }

  // Adds a version and makes it the active one. A new skill starts in `state`.
  // A skill that is saved again keeps its state.
  save(input: {
    deviceId: string;
    name: string;
    summary: string;
    source: string;
    seconds: number;
    needs?: string[];
    note?: string | null;
    state?: SkillState;
    // The version compiled, kept with it.
    code?: Omit<StoredCode, "versionId" | "seconds">;
  }): SkillWithVersion {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    return this.ctx.storage.transactionSync(() => {
      sql.exec(
        `INSERT INTO skills (device_id, name, summary, state, active_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT (device_id, name) DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at`,
        input.deviceId,
        input.name,
        input.summary,
        input.state ?? "active",
        now,
        now,
      );
      const { id } = sql
        .exec<{ id: number }>("SELECT id FROM skills WHERE device_id = ? AND name = ?", input.deviceId, input.name)
        .one();
      const { number } = sql
        .exec<{ number: number }>("SELECT COALESCE(MAX(number), 0) + 1 AS number FROM skill_versions WHERE skill_id = ?", id)
        .one();
      sql.exec(
        `INSERT INTO skill_versions (skill_id, number, source, seconds, needs, review, note, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
        id,
        number,
        input.source,
        input.seconds,
        JSON.stringify(input.needs ?? []),
        input.note ?? null,
        now,
      );
      sql.exec("UPDATE skills SET active_version = ? WHERE id = ?", number, id);
      const saved = this.byId(id)!;
      if (input.code) this.putCode({ ...input.code, versionId: saved.version.id, seconds: input.seconds });
      return saved;
    });
  }

  setState(skillId: number, state: SkillState): SkillWithVersion | null {
    this.ctx.storage.sql.exec("UPDATE skills SET state = ?, updated_at = ? WHERE id = ?", state, Date.now(), skillId);
    return this.byId(skillId);
  }

  // Makes an earlier version the active one again. Null if there is no such version.
  rollback(skillId: number, number: number): SkillWithVersion | null {
    const found = this.ctx.storage.sql
      .exec("SELECT 1 FROM skill_versions WHERE skill_id = ? AND number = ?", skillId, number)
      .toArray();
    if (found.length === 0) return null;
    this.ctx.storage.sql.exec("UPDATE skills SET active_version = ?, updated_at = ? WHERE id = ?", number, Date.now(), skillId);
    return this.byId(skillId);
  }

  // A compiled code of one of the nui's own skills, by its id.
  code(deviceId: string, id: string): StoredCode | null {
    const row = this.ctx.storage.sql
      .exec<{ id: string; picoruby: string; version_id: number; bytes: ArrayBuffer; seconds: number }>(
        `SELECT c.id, c.picoruby, c.version_id, c.bytes, c.seconds FROM codes c
         JOIN skill_versions v ON v.id = c.version_id JOIN skills s ON s.id = v.skill_id
         WHERE c.id = ? AND s.device_id = ? LIMIT 1`,
        id,
        deviceId,
      )
      .toArray()[0];
    if (!row) return null;
    return { id: row.id, picoruby: row.picoruby, versionId: row.version_id, bytes: new Uint8Array(row.bytes), seconds: row.seconds };
  }

  // Keeps a compiled version. The same version compiled again has the same id
  // and the same bytes, so the first one is kept.
  putCode(code: StoredCode): void {
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO codes (id, picoruby, version_id, bytes, seconds, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      code.id,
      code.picoruby,
      code.versionId,
      code.bytes,
      code.seconds,
      Date.now(),
    );
  }

  private byId(skillId: number): SkillWithVersion | null {
    return this.withVersions("s.id = ?", "s.id", skillId)[0] ?? null;
  }

  // The skills that match `where`, each with its active version, in one query.
  private withVersions(where: string, order: string, ...params: (string | number)[]): SkillWithVersion[] {
    return this.ctx.storage.sql
      .exec<SkillRow & VersionColumns>(
        `SELECT s.*, v.id AS v_id, v.skill_id AS v_skill_id, v.number AS v_number, v.source AS v_source,
           v.seconds AS v_seconds, v.needs AS v_needs, v.review AS v_review, v.note AS v_note, v.created_at AS v_created_at
         FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
         WHERE ${where} ORDER BY ${order}`,
        ...params,
      )
      .toArray()
      .map((row) => ({
        ...skill(row),
        version: version({
          id: row.v_id,
          skill_id: row.v_skill_id,
          number: row.v_number,
          source: row.v_source,
          seconds: row.v_seconds,
          needs: row.v_needs,
          review: row.v_review,
          note: row.v_note,
          created_at: row.v_created_at,
        }),
      }));
  }
}
