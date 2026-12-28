-- What a job that makes a skill works on: the files of its working folder, and
-- each turn of the LLM with the tools it called. Times are milliseconds since
-- the epoch.

-- The working folder of a job: skill.rb, scenarios/*.json, notes.md, data/*.
CREATE TABLE skill_coding_job_files (
  skill_coding_job_id TEXT NOT NULL REFERENCES skill_coding_jobs (id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (skill_coding_job_id, path)
) STRICT;

-- One turn of the LLM: the response, the tools it called, and what they
-- returned, which go to the LLM in the next turn. A turn that runs again
-- writes the same row again.
CREATE TABLE skill_coding_job_turns (
  skill_coding_job_id TEXT NOT NULL REFERENCES skill_coding_jobs (id) ON DELETE CASCADE,
  -- Counted from 1 in each job.
  n INTEGER NOT NULL,
  -- The id of the response, which the next turn goes on from.
  response_id TEXT NOT NULL,
  -- JSON: [{"id", "name", "arguments"}], and [{"id", "output"}] in the same order.
  calls TEXT NOT NULL,
  outputs TEXT NOT NULL,
  -- What the turn cost in US dollars.
  usd REAL NOT NULL,
  -- JSON of what the turn came to: {"kind": "continue"}, a submitted skill
  -- for the review, or a missing part (turn.ts). The calls after the one
  -- that handed something in did not run.
  outcome TEXT NOT NULL,
  -- How often the turn ran the simulator: the simulate calls that ran.
  simulations INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (skill_coding_job_id, n)
) STRICT;
