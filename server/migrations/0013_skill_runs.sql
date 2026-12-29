-- How each version of a skill went on the nui (server/src/models/skills/runs.ts), to
-- find the skills that pass the simulator and the review but not the nui.
-- Times are milliseconds since the epoch.
--
-- One row for each code that ran the skill, however often the code ran it.
CREATE TABLE skill_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES skill_versions (id) ON DELETE CASCADE,
  -- done: it ended by itself, or handed over to the server with think.
  -- error: an exception. timeout: the nui stopped it as it ran too long.
  -- stopped: a tap, another code, or the end of the code that ran it.
  result TEXT NOT NULL CHECK (result IN ('done', 'error', 'timeout', 'stopped')),
  -- The message of the exception, or NULL.
  error TEXT,
  -- From when the code first ran it until it last ended, with the time that
  -- the nui spoke and listened.
  ms INTEGER NOT NULL,
  -- When the server heard of it.
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX skill_runs_by_version ON skill_runs (version_id, at);
