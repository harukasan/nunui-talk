-- What the coding agent asks, through the nui, about the skill it makes, when
-- it cannot decide by itself. The job waits (state waiting_owner) until the
-- answer comes or the time for it is over. Times are milliseconds since the
-- epoch.
CREATE TABLE skill_coding_job_questions (
  -- A random UUID, which the LLM never sees: the code that asks gives the
  -- answer back with it.
  id TEXT NOT NULL PRIMARY KEY,
  skill_coding_job_id TEXT NOT NULL REFERENCES skill_coding_jobs (id) ON DELETE CASCADE,
  -- The turn that asked: a turn asks one question at most.
  n INTEGER NOT NULL,
  -- What the nui says, in hiragana.
  question TEXT NOT NULL,
  -- A JSON array of the answers that the agent offers, the one it would take
  -- by itself first.
  choices TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- How often the nui was given the question, and when last, or null.
  asked INTEGER NOT NULL DEFAULT 0,
  asked_at INTEGER,
  -- What was answered, or null when nobody did.
  answer TEXT,
  -- When the nui gave the answer, or told that there was none, or null.
  answered_at INTEGER,
  -- When the job stopped waiting, with an answer or without, or null until
  -- then. Later than answered_at when the job was not told of the answer.
  closed_at INTEGER,
  UNIQUE (skill_coding_job_id, n)
) STRICT;
