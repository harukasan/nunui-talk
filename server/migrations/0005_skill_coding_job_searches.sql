-- How often the LLM searched the web in a turn. A job may search only so
-- often, and each search costs as much as a call (usage.ts).
ALTER TABLE skill_coding_job_turns ADD COLUMN searches INTEGER NOT NULL DEFAULT 0;
-- How often a turn fetched a page: the fetch_page calls that ran.
ALTER TABLE skill_coding_job_turns ADD COLUMN fetches INTEGER NOT NULL DEFAULT 0;

-- What a call of a tool that sends requests out (simulate, submit,
-- fetch_page) returned, kept as soon as it ran: a turn that failed to be kept
-- and runs again uses it, and does not send the requests again. The batch that
-- keeps the turn deletes the rows of the turn.
CREATE TABLE skill_coding_job_calls (
  skill_coding_job_id TEXT NOT NULL REFERENCES skill_coding_jobs (id) ON DELETE CASCADE,
  -- The turn, and the id of the call in its response.
  n INTEGER NOT NULL,
  call_id TEXT NOT NULL,
  -- JSON of what the call returned (ToolResult in tools.ts).
  result TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (skill_coding_job_id, n, call_id)
) STRICT;
