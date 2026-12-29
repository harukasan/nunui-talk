-- The call that a coding job is at, for the dashboard, as JSON:
-- {"name", "arguments"}, where the arguments may be only those known so far, or
-- null while the LLM thinks and while the job does not run.
ALTER TABLE skill_coding_jobs ADD COLUMN doing TEXT;
