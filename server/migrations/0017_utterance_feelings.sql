-- How the person seemed to feel when saying an utterance, and the mood that this
-- put the nui in, as read before the reply. Goes with the utterance. One that is
-- too long for one row has its feelings at the first. Whose feelings they are is
-- not here.
CREATE TABLE utterance_feelings (
  episode_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  -- The most probable ones.
  feeling TEXT NOT NULL,
  mood TEXT NOT NULL,
  -- From 1 (dark, tired) to 5 (bright, lively). Null when it was not told.
  brightness REAL CHECK (brightness BETWEEN 1 AND 5),
  energy REAL CHECK (energy BETWEEN 1 AND 5),
  -- Of the questions, as numbers from other questions do not compare. 1 is from
  -- before the numbers were recorded.
  version INTEGER NOT NULL,
  -- {"feeling": {"うれしい": 0.6, ...}, "mood": {...}}: how sure the reading is of
  -- each choice, not how strong the feeling is. Null with version 1.
  probabilities TEXT CHECK (json_valid(probabilities)),
  PRIMARY KEY (episode_id, seq),
  FOREIGN KEY (episode_id, seq) REFERENCES utterances (episode_id, seq) ON DELETE CASCADE
) STRICT;
