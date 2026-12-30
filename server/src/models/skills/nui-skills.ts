import { toHiragana } from "../../aquestalk/normalize";
import type { SkillArg } from "./args";
import type { SkillCode, StoredCode } from "./code";
import { argsOf, keepSummaries, selectSkills, type SkillRow, SUMMARY, type VersionRow, versionOf } from "./rows";
import type { SkillRun } from "./runs";
import { Skill } from "./skill";
import { MAX_USABLE_SKILLS, type SkillState, type SkillSummary, type SkillVersion, USABLE_STATES } from "./values";

// What a save writes: the skill, and the version that it adds.
export interface SkillInput {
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
  code?: SkillCode;
}

// The skills of a nui: finds them and saves them. What changes one that is
// there is in Skill.
export class NuiSkills {
  // A nui without a client certificate keeps its skills under "".
  private readonly key: string;

  constructor(
    private readonly db: D1Database,
    nuiId: string | null,
  ) {
    this.key = nuiId ?? "";
  }

  // The skill of the name, whatever its state unless it was deleted, or null.
  async find(name: string): Promise<Skill | null> {
    const row = await this.db
      .prepare(selectSkills("s.nui_id = ? AND s.name = ? AND s.deleted_at IS NULL", "s.id"))
      .bind(this.key, name)
      .first<SkillRow>();
    return row && new Skill(this.db, row);
  }

  // The skill of the name that a reply can call, or null.
  async findUsable(name: string): Promise<Skill | null> {
    const skill = await this.find(name);
    return skill && USABLE_STATES.includes(skill.state) ? skill : null;
  }

  // The skill that a name in hiragana means in a proposal, whatever its state
  // unless it was deleted, or null: the skill of that name, or one saved by hand
  // with the same name in katakana.
  async findForProposal(name: string): Promise<{ id: number; name: string } | null> {
    const { results } = await this.db
      .prepare("SELECT id, name FROM skills WHERE nui_id = ? AND deleted_at IS NULL ORDER BY id")
      .bind(this.key)
      .all<{ id: number; name: string }>();
    return results.find((s) => s.name === name) ?? results.find((s) => toHiragana(s.name) === name) ?? null;
  }

  // The skills that a reply can call, the most recently changed first.
  async usable(limit: number = MAX_USABLE_SKILLS): Promise<SkillSummary[]> {
    const { results } = await this.db
      .prepare(
        `SELECT s.name, ${SUMMARY} AS summary, v.seconds, v.args FROM skills s
         JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
         WHERE s.nui_id = ? AND s.deleted_at IS NULL AND s.state IN (${USABLE_STATES.map(() => "?").join(", ")})
         ORDER BY s.updated_at DESC, s.id DESC LIMIT ?`,
      )
      .bind(this.key, ...USABLE_STATES, limit)
      .all<{ name: string; summary: string; seconds: number; args: string | null }>();
    return results.map(({ args, ...row }) => (args === null ? row : { ...row, args: argsOf(args) }));
  }

  // Adds a version and makes it the active one. A new skill starts in `state`;
  // a skill that is saved again keeps its state, and is restored if it was
  // deleted. The statements of `also` run in the same transaction, after the
  // save.
  async save(input: SkillInput, also: D1PreparedStatement[] = []): Promise<Skill> {
    const now = Date.now();
    const skill = this.db
      .prepare(
        `INSERT INTO skills (nui_id, name, summary, state, active_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (nui_id, name) DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(this.key, input.name, input.summary, input.state ?? "active", now, now);
    return this.write(skill, input, now, also);
  }

  // Saves a skill of a name that the nui does not have yet, as its first
  // version, in `state`. Null when the nui has a skill of that name, whatever
  // its state: a skill that is made new never changes one that is there. A
  // deleted skill does not hold its name: the new one takes its place, and its
  // versions stay before the new one.
  async create(input: SkillInput, also: D1PreparedStatement[] = []): Promise<Skill | null> {
    const now = Date.now();
    const taken = await this.db
      .prepare("SELECT 1 FROM skills WHERE nui_id = ? AND name = ? AND deleted_at IS NULL")
      .bind(this.key, input.name)
      .first();
    if (taken) return null;
    // A skill of the name saved or restored since fails the batch: its name
    // would become NULL, which the column does not take.
    const skill = this.db
      .prepare(
        `INSERT INTO skills (nui_id, name, summary, state, active_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (nui_id, name) DO UPDATE SET name = CASE WHEN skills.deleted_at IS NULL THEN NULL ELSE skills.name END,
           summary = excluded.summary, state = excluded.state, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(this.key, input.name, input.summary, input.state ?? "active", now, now);
    return this.write(skill, input, now, also);
  }

  // Saves the skill that was made again: a new version, which becomes the
  // active one, and the skill goes to `state`, also when it was stopped. The
  // versions before stay, to roll back to.
  async remake(input: SkillInput & { state: SkillState }, also: D1PreparedStatement[] = []): Promise<Skill> {
    const now = Date.now();
    const skill = this.db
      .prepare(
        `INSERT INTO skills (nui_id, name, summary, state, active_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (nui_id, name) DO UPDATE SET summary = excluded.summary, state = excluded.state, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(this.key, input.name, input.summary, input.state, now, now);
    return this.write(skill, input, now, also);
  }

  // Writes the skill with `skill`, then a new version that becomes the active
  // one, and its code. The summary goes to both the skill and the version
  // (see SUMMARY).
  private async write(skill: D1PreparedStatement, input: SkillInput, now: number, also: D1PreparedStatement[]): Promise<Skill> {
    const { db, key } = this;
    const { name, seconds, code } = input;
    // A batch is one transaction, and the number is made inside it, so two
    // saves at the same time get two numbers. A new skill refers to its first
    // version before that is written.
    const statements = [
      db.prepare("PRAGMA defer_foreign_keys = true"),
      keepSummaries(db, "nui_id = ? AND name = ?").bind(key, name),
      skill,
      db
        .prepare(
          `INSERT INTO skill_versions (skill_id, number, summary, source, args, seconds, note, review, created_at)
           SELECT s.id, (SELECT COALESCE(MAX(number), 0) + 1 FROM skill_versions WHERE skill_id = s.id), ?, ?, ?, ?, ?, ?, ?
           FROM skills s WHERE s.nui_id = ? AND s.name = ?`,
        )
        .bind(input.summary, input.source, input.args?.length ? JSON.stringify(input.args) : null, seconds, input.note ?? null, input.review ?? null, now, key, name),
      db
        .prepare(
          `UPDATE skills SET active_version = (SELECT MAX(number) FROM skill_versions WHERE skill_id = skills.id)
           WHERE nui_id = ? AND name = ?`,
        )
        .bind(key, name),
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
          .bind(code.id, code.picoruby, code.bytes, now, key, name),
      );
    }
    statements.push(...also, db.prepare(selectSkills("s.nui_id = ? AND s.name = ?", "s.id")).bind(key, name));
    const saved = (await db.batch<SkillRow>(statements)).at(-1)!;
    return new Skill(db, saved.results[0]);
  }

  // A compiled code of one of the nui's own skills, by its id.
  async code(id: string): Promise<StoredCode | null> {
    const row = await this.db
      .prepare(
        `SELECT c.id, c.picoruby, c.version_id, c.bytes, v.seconds FROM skill_codes c
         JOIN skill_versions v ON v.id = c.version_id JOIN skills s ON s.id = v.skill_id
         WHERE c.id = ? AND s.nui_id = ? LIMIT 1`,
      )
      .bind(id, this.key)
      // D1 gives a BLOB as an array of its bytes.
      .first<{ id: string; picoruby: string; version_id: number; bytes: number[]; seconds: number }>();
    if (!row) return null;
    return { id: row.id, picoruby: row.picoruby, versionId: row.version_id, bytes: new Uint8Array(row.bytes), seconds: row.seconds };
  }

  // The version of a skill, by the skill's name, that a compiled code of the
  // nui is of, or null. Two skills may have the same code, so the id alone does
  // not tell the skill. Of versions with the same code, the active one, or the
  // newest.
  async versionOfCode(name: string, id: string): Promise<SkillVersion | null> {
    const row = await this.db
      .prepare(
        `SELECT v.*, ${SUMMARY} AS summary FROM skill_codes c
         JOIN skill_versions v ON v.id = c.version_id JOIN skills s ON s.id = v.skill_id
         WHERE c.id = ? AND s.nui_id = ? AND s.name = ? ORDER BY v.number = s.active_version DESC, v.id DESC LIMIT 1`,
      )
      .bind(id, this.key, name)
      .first<VersionRow>();
    return row && versionOf(row);
  }

  // A version of a skill by the skill's name, or null, for the dashboard.
  async version(name: string, number: number): Promise<SkillVersion | null> {
    const row = await this.db
      .prepare(
        `SELECT v.*, ${SUMMARY} AS summary FROM skill_versions v JOIN skills s ON s.id = v.skill_id
         WHERE s.nui_id = ? AND s.name = ? AND v.number = ?`,
      )
      .bind(this.key, name, number)
      .first<VersionRow>();
    return row && versionOf(row);
  }

  // Keeps a run of the version that the code is of: of versions with the same
  // code, the active one, or the newest, as versionOfCode. False when the nui
  // has no such skill.
  async ran(run: SkillRun): Promise<boolean> {
    const { meta } = await this.db
      .prepare(
        `INSERT INTO skill_runs (version_id, result, error, ms, at)
         SELECT v.id, ?, ?, ?, ? FROM skill_codes c
         JOIN skill_versions v ON v.id = c.version_id JOIN skills s ON s.id = v.skill_id
         WHERE c.id = ? AND s.nui_id = ? AND s.name = ? ORDER BY v.number = s.active_version DESC, v.id DESC LIMIT 1`,
      )
      .bind(run.result, run.error ?? null, run.ms, Date.now(), run.id, this.key, run.name)
      .run();
    return meta.changes > 0;
  }
}
