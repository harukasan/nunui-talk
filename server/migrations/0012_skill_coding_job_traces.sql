-- Why the coding agent and the reviewer did what they did, and what they were
-- told, to make them better. Kept for some weeks only (TRACE_DAYS in
-- server/src/models/skill-coding-job/traces.ts): nothing else reads it, and a job runs
-- the same without it. Times are milliseconds since the epoch.

-- The instructions and the tools of a request, once for each text.
CREATE TABLE skill_coding_prompts (
  -- The SHA-256 of prompt, in hex.
  id TEXT NOT NULL PRIMARY KEY,
  -- JSON: {"instructions", "tools"} as they went to the LLM.
  prompt TEXT NOT NULL,
  -- When it was used first.
  created_at INTEGER NOT NULL
) STRICT;

-- One answer of the LLM: a turn of the coding agent, or a review.
CREATE TABLE skill_coding_job_traces (
  skill_coding_job_id TEXT NOT NULL REFERENCES skill_coding_jobs (id) ON DELETE CASCADE,
  -- agent: n is the turn, as in skill_coding_job_turns. reviewer: n is the
  -- review, as in skill_coding_job_reviews.
  role TEXT NOT NULL CHECK (role IN ('agent', 'reviewer')),
  n INTEGER NOT NULL,
  model TEXT NOT NULL,
  -- How much it reasons, or null for the model's default.
  effort TEXT,
  prompt_id TEXT NOT NULL REFERENCES skill_coding_prompts (id),
  -- What it was given besides the prompt, or null for the outputs of the turn
  -- before, which skill_coding_job_turns has.
  input TEXT,
  -- The summary of its reasoning, as OpenAI gives it, or null without one.
  thinking TEXT,
  -- What it wrote besides the calls of tools, or null.
  said TEXT,
  -- JSON of what it did with OpenAI's web search: [{"type", "queries", "url", …}].
  searches TEXT NOT NULL,
  -- The tokens, or null when the response did not tell them. input_tokens has
  -- cached_tokens in it, and output_tokens has reasoning_tokens.
  input_tokens INTEGER,
  cached_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  -- How long the LLM took to answer.
  ms INTEGER NOT NULL,
  -- When it answered.
  at INTEGER NOT NULL,
  PRIMARY KEY (skill_coding_job_id, role, n)
) STRICT;
CREATE INDEX skill_coding_job_traces_by_time ON skill_coding_job_traces (at);
