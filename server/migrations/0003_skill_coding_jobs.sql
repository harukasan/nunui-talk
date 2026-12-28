-- Making skills (わざ) when a nui is asked to: what the nui offered to make,
-- and the coding jobs that make them. Times are milliseconds since the epoch.

-- A skill that the LLM offered to make in a reply. The nui asks whether it may,
-- and on yes the code of the server accepts the proposal (accepted_at) with
-- ぬいRPC skill.accept_proposal, which starts the coding job.
CREATE TABLE skill_proposals (
  -- A random UUID, which the LLM never sees, so that its code cannot start a job.
  id TEXT NOT NULL PRIMARY KEY,
  -- As skills.nui_id: '' without a client certificate.
  nui_id TEXT NOT NULL,
  -- The name of the skill to make, in hiragana.
  name TEXT NOT NULL,
  -- One line of what it is for.
  summary TEXT NOT NULL,
  -- What the speaker asked for, in detail, for the one who makes it.
  request TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- When the nui accepted it after the answer was yes, or null.
  accepted_at INTEGER
) STRICT;
CREATE INDEX skill_proposals_by_nui ON skill_proposals (nui_id, created_at);

-- A job that makes a skill, or repairs one that failed on the nui.
CREATE TABLE skill_coding_jobs (
  -- A random UUID.
  id TEXT NOT NULL PRIMARY KEY,
  nui_id TEXT NOT NULL,
  -- The proposal that the job makes: one job at most for each.
  skill_proposal_id TEXT UNIQUE REFERENCES skill_proposals (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create', 'repair')),
  state TEXT NOT NULL CHECK (
    state IN ('queued', 'waiting_owner', 'running', 'reviewing', 'done', 'failed', 'needs_part', 'stopped')
  ),
  -- The name of the skill, and what to make or repair.
  name TEXT NOT NULL,
  request TEXT NOT NULL,
  -- The skill that the job saved or repairs, once there is one.
  skill_id INTEGER REFERENCES skills (id) ON DELETE SET NULL,
  -- How many turns of the LLM, and what they cost in US dollars.
  turns INTEGER NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  -- What came of it, for the dashboard and the notice.
  result TEXT
) STRICT;
CREATE INDEX skill_coding_jobs_by_nui ON skill_coding_jobs (nui_id, created_at);
