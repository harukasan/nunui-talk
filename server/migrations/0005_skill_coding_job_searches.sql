-- How often the LLM searched the web in a turn. A job may search only so
-- often, and each search costs as much as a call (usage.ts).
ALTER TABLE skill_coding_job_turns ADD COLUMN searches INTEGER NOT NULL DEFAULT 0;
-- How often a turn fetched a page: the fetch_page calls that ran.
ALTER TABLE skill_coding_job_turns ADD COLUMN fetches INTEGER NOT NULL DEFAULT 0;
