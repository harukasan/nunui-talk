import type { SkillArg } from "./args";
import type { SkillFields, SkillState, SkillVersion, SkillWithVersion } from "./values";

// How the tables of the skills are read: the SQL and the rows that Skill and
// NuiSkills share.

type SkillColumns = {
  id: number;
  nui_id: string;
  name: string;
  state: SkillState;
  active_version: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
};

export type VersionRow = {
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

// The columns of the active version, as selectSkills names them.
type VersionColumns = { [K in keyof VersionRow as `v_${K}`]: VersionRow[K] };
export type SkillRow = SkillColumns & VersionColumns;

const skill = (row: SkillColumns): SkillFields => ({
  id: row.id,
  deviceId: row.nui_id,
  name: row.name,
  state: row.state,
  activeVersion: row.active_version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  deletedAt: row.deleted_at,
});

export const argsOf = (json: string | null) => (json === null ? [] : (JSON.parse(json) as SkillArg[]));

export const versionOf = (row: VersionRow): SkillVersion => ({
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
export const SUMMARY = "COALESCE(NULLIF(v.summary, ''), s.summary)";

// Run before the summary of the skills that match `where` changes: gives the
// versions that the Worker before wrote with '' the summary of the skill,
// which is what it read for them.
export const keepSummaries = (db: D1Database, where: string) =>
  db.prepare(
    `UPDATE skill_versions SET summary = (SELECT summary FROM skills WHERE skills.id = skill_versions.skill_id)
     WHERE summary = '' AND skill_id IN (SELECT id FROM skills WHERE ${where})`,
  );

// The skills that match `where`, each with its active version, in one query.
export const selectSkills = (where: string, order: string) =>
  `SELECT s.*, v.id AS v_id, v.skill_id AS v_skill_id, v.number AS v_number, ${SUMMARY} AS v_summary, v.source AS v_source,
     v.args AS v_args, v.seconds AS v_seconds, v.note AS v_note, v.review AS v_review,
     v.created_at AS v_created_at
   FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
   WHERE ${where} ORDER BY ${order}`;

export const fieldsOf = (row: SkillRow): SkillWithVersion => ({
  ...skill(row),
  version: versionOf({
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
