-- The skills (わざ): code that a nui keeps by name and runs when it is asked to.
-- What the nui can do, next to the episodes, what happened. Times are
-- milliseconds since the epoch.

CREATE TABLE skills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The CN of the client certificate of the nui that made it, as in episodes,
  -- but '' without one: UNIQUE would take two nulls as different.
  nui_id TEXT NOT NULL,
  name TEXT NOT NULL,
  -- One line of what it is for, which the LLM reads.
  summary TEXT NOT NULL,
  -- trial and active can be called from a reply.
  state TEXT NOT NULL CHECK (state IN ('draft', 'trial', 'active', 'stopped')),
  -- The number of the version that runs.
  active_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (nui_id, name),
  -- The version refers to the skill too, so a batch that writes a new skill
  -- begins with PRAGMA defer_foreign_keys = true.
  FOREIGN KEY (id, active_version) REFERENCES skill_versions (skill_id, number)
) STRICT;

-- Every version of a skill, so that an earlier one can be made active again.
CREATE TABLE skill_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_id INTEGER NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
  -- Counted from 1 in each skill.
  number INTEGER NOT NULL,
  source TEXT NOT NULL,
  -- How long it says it runs.
  seconds INTEGER NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (skill_id, number)
) STRICT;

-- The versions compiled to mrb. The id is made from the code and the PicoRuby
-- that compiled it, so two versions with the same code have the same id, each
-- in its own row: a nui gets only the code of its own skills.
CREATE TABLE skill_codes (
  id TEXT NOT NULL,
  version_id INTEGER NOT NULL REFERENCES skill_versions (id) ON DELETE CASCADE,
  -- The revision of the PicoRuby that compiled it.
  picoruby TEXT NOT NULL,
  bytes BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (id, version_id)
) STRICT;
