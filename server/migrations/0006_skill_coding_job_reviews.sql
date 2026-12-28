-- The AI review of a skill that the one who makes it submitted, and the
-- review that let a version of a skill be used. Times are milliseconds since
-- the epoch.

-- Each review of a job: one for each submit that passed the checks.
CREATE TABLE skill_coding_job_reviews (
  skill_coding_job_id TEXT NOT NULL REFERENCES skill_coding_jobs (id) ON DELETE CASCADE,
  -- Counted from 1 in each job.
  n INTEGER NOT NULL,
  -- Null when the reviewer answered with no verdict, as when it refused.
  verdict TEXT CHECK (verdict IN ('pass', 'fix', 'reject')),
  -- JSON: {"verdict", "reasons", "checks"}, as the reviewer returned it, or
  -- {"why"} with what it said when it gave no verdict.
  review TEXT NOT NULL,
  -- 1 when what the reviewer answered was applied to the job (one with no
  -- verdict fails it), 0 when the job had ended (stopped, or taken as stuck)
  -- before it came: the review is kept for what it cost.
  applied INTEGER NOT NULL CHECK (applied IN (0, 1)),
  -- What the review cost in US dollars.
  usd REAL NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (skill_coding_job_id, n)
) STRICT;

-- JSON of the review that passed the version, or null for one saved in the
-- dashboard.
ALTER TABLE skill_versions ADD COLUMN review TEXT;

-- What a version is for, the one line that the LLM reads, belongs to the
-- version, as the review read it with its code: a rollback brings back the
-- summary of the version it makes active.
ALTER TABLE skill_versions ADD COLUMN summary TEXT NOT NULL DEFAULT '';
UPDATE skill_versions SET summary = (SELECT summary FROM skills WHERE skills.id = skill_versions.skill_id);
-- skills.summary stays, for the Worker before this one, which reads and writes
-- it, and writes '' to skill_versions.summary: D1 is migrated before the new
-- Worker is deployed. The Worker writes the summary of the active version to
-- both, and reads skills.summary where skill_versions.summary is ''. Drop the
-- column in a later migration, when no Worker that uses it is left (see
-- docs/database.md).
