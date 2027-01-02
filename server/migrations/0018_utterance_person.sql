-- Who said an utterance, known from the voice: a person who is registered
-- (speaker_identification_people). NULL for what the nui said, for a voice that
-- was not known or not compared, and for what was said before this. Deleting the
-- person leaves what they said, without who it was.
ALTER TABLE utterances ADD COLUMN person_id INTEGER REFERENCES speaker_identification_people (id) ON DELETE SET NULL;
-- For the foreign key: else deleting a person reads every utterance.
CREATE INDEX utterances_by_person ON utterances (person_id);
