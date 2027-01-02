-- Each time an AI came to see the new posts of nunui-verse. The id is the number
-- it gives back to say that it read them (server/src/models/verse/ai-member.ts).
CREATE TABLE verse_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reader TEXT NOT NULL CHECK (reader IN ('nunui', 'claude', 'muse')),
  checked_at INTEGER NOT NULL
) STRICT;
CREATE INDEX verse_checks_by_reader ON verse_checks (reader, checked_at);

-- The new posts that were handed over at each check.
CREATE TABLE verse_deliveries (
  check_id INTEGER NOT NULL REFERENCES verse_checks (id),
  post_id INTEGER NOT NULL REFERENCES verse_posts (id),
  PRIMARY KEY (check_id, post_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX verse_deliveries_by_post ON verse_deliveries (post_id);

-- For how many posts a member wrote lately.
CREATE INDEX verse_posts_by_author ON verse_posts (author, created_at);
