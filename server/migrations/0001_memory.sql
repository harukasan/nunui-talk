-- The long-term memory, after the kinds of memory that people have: here the
-- episodes, that is what happened when. The dashboard's store is the working
-- memory, and moves an episode here once it is over. Times are milliseconds
-- since the epoch.

-- What happened from when somebody came to talk until it was quiet again.
CREATE TABLE episodes (
  -- A random UUID.
  id TEXT NOT NULL PRIMARY KEY,
  -- The CN of the nui's client certificate, or null without one.
  nui_id TEXT,
  started_at INTEGER NOT NULL
) STRICT;
CREATE INDEX episodes_by_nui ON episodes (nui_id, started_at);

-- What was said in an episode, word for word. A text or a code that is too long
-- for one row goes on in the next.
CREATE TABLE utterances (
  episode_id TEXT NOT NULL REFERENCES episodes (id) ON DELETE CASCADE,
  -- The place in the episode, counted together with the programs.
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  speaker TEXT NOT NULL CHECK (speaker IN ('person', 'nui')),
  text TEXT NOT NULL,
  PRIMARY KEY (episode_id, seq)
) STRICT;

-- What the nui ran in an episode: a code written for it, or a skill by its name
-- and the number of its version, as the store of the skills has the code.
CREATE TABLE programs (
  episode_id TEXT NOT NULL REFERENCES episodes (id) ON DELETE CASCADE,
  -- The place in the episode, counted together with the utterances.
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  code TEXT,
  skill_name TEXT,
  -- Null for a skill that ran before its version was recorded.
  skill_version INTEGER,
  PRIMARY KEY (episode_id, seq),
  CHECK ((code IS NULL) <> (skill_name IS NULL)),
  CHECK (skill_version IS NULL OR skill_name IS NOT NULL)
) STRICT;
