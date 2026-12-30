-- The people whose voices the nuis remember, to tell who speaks
-- (server/src/models/speaker-identification/). Only the people who asked for
-- it, whom the dashboard adds. Times are milliseconds since the epoch.
CREATE TABLE speaker_identification_people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;

-- What the Worker of speaker-identification/ computed from each utterance of a
-- registration: 192 little-endian 32-bit floats of length 1. The recording is
-- not kept.
CREATE TABLE speaker_identification_voices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES speaker_identification_people (id) ON DELETE CASCADE,
  voice BLOB NOT NULL CHECK (length(voice) = 768),
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX speaker_identification_voices_by_person ON speaker_identification_voices (person_id);

-- The registration that goes on at each nui: the nui says sentences, and what
-- repeats them is the voice of the person, until there are enough.
CREATE TABLE speaker_identification_registrations (
  -- "" for a nui without a client certificate, as in skills.
  nui_id TEXT PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES speaker_identification_people (id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  -- When the nui began to say the sentences the last time, or NULL.
  repeating_at INTEGER,
  -- How many utterances were kept, and how many were too short.
  kept INTEGER NOT NULL DEFAULT 0,
  too_short INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX speaker_identification_registrations_by_person ON speaker_identification_registrations (person_id);
