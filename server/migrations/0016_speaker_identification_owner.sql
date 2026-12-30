-- The person who is the owner of the nuis: one, or nobody yet. The nui calls
-- the owner マスター when it knows the voice.
ALTER TABLE speaker_identification_people ADD COLUMN owner INTEGER NOT NULL DEFAULT 0 CHECK (owner IN (0, 1));
