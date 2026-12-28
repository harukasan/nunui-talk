import { DurableObject } from "cloudflare:workers";

// The most values that one statement of D1 can bind.
const MAX_BOUND = 100;

// The tables that are moved: the one here, the one in D1, the columns, how to
// read them here, and the key. What nothing ever wrote (skill_files, needs and
// review) is left out.
const TABLES = [
  {
    from: "skills",
    to: "skills",
    // skills.summary is kept for the Worker before (see 0006_skill_coding_job_reviews.sql).
    columns: ["id", "nui_id", "name", "summary", "state", "active_version", "created_at", "updated_at"],
    read: "id, device_id AS nui_id, name, summary, state, active_version, created_at, updated_at",
    key: "id",
  },
  {
    // The summary was the skill's here; in D1 each version has it.
    from: "skill_versions v JOIN skills s ON s.id = v.skill_id",
    to: "skill_versions",
    columns: ["id", "skill_id", "number", "summary", "source", "seconds", "note", "created_at"],
    read: "v.*, s.summary",
    key: "id",
  },
  {
    from: "codes",
    to: "skill_codes",
    columns: ["id", "version_id", "picoruby", "bytes", "created_at"],
    read: "*",
    key: "id, version_id",
  },
];

// Where the skills were before D1 (see store.ts). It only moves what it has
// there, once, and keeps its own rows. Delete the class once the skills of
// production are moved.
export class SkillStore extends DurableObject<Env> {
  async move(): Promise<void> {
    const { sql, kv } = this.ctx.storage;
    if (kv.get("moved")) return;
    const statements: D1PreparedStatement[] = [];
    const counts: Record<string, number> = {};
    // A store that never had a skill has no tables.
    const made = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'skills'").toArray().length > 0;
    for (const { from, to, columns, read, key } of made ? TABLES : []) {
      const rows = sql.exec(`SELECT ${read} FROM ${from}`).toArray();
      counts[to] = rows.length;
      const size = Math.floor(MAX_BOUND / columns.length);
      for (let i = 0; i < rows.length; i += size) {
        const some = rows.slice(i, i + size);
        const values = `(${columns.map(() => "?").join(", ")})`;
        statements.push(
          this.env.DB.prepare(
            `INSERT INTO ${to} (${columns.join(", ")}) VALUES ${some.map(() => values).join(", ")}
             ON CONFLICT (${key}) DO NOTHING`,
          ).bind(...some.flatMap((row) => columns.map((column) => row[column]))),
        );
      }
    }
    // All or nothing, and in any order of the skills and their versions, which
    // refer to each other. If this stops before it is marked, the next move
    // writes the same rows, which D1 has already and leaves as they are.
    if (statements.length > 0) {
      await this.env.DB.batch([this.env.DB.prepare("PRAGMA defer_foreign_keys = true"), ...statements]);
    }
    kv.put("moved", true);
    if (statements.length > 0) console.log({ movedSkills: counts });
  }
}
