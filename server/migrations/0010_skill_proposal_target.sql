-- The skill that the proposal is to make again, or null for a new skill. A
-- proposal is accepted only while its name still means that skill (or none),
-- so that a job changes only the skill that the nui asked about.
ALTER TABLE skill_proposals ADD COLUMN skill_id INTEGER REFERENCES skills (id) ON DELETE SET NULL;
