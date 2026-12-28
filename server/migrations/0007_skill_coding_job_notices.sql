-- What a nui tells the next time it talks: that a skill it was asked to make
-- is ready, or could not be made. What it says is chosen when a reply reads
-- it, from the job and its skill as they are then. Times are milliseconds
-- since the epoch.
CREATE TABLE skill_coding_job_notices (
  id TEXT PRIMARY KEY,
  -- As in skill_coding_jobs.
  nui_id TEXT NOT NULL,
  -- The job that the notice tells of: one notice for each job.
  skill_coding_job_id TEXT NOT NULL UNIQUE REFERENCES skill_coding_jobs (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  -- When a reply that told it was sent to the nui, or null until then.
  sent_at INTEGER
) STRICT;

CREATE INDEX skill_coding_job_notices_unread ON skill_coding_job_notices (nui_id, sent_at);
