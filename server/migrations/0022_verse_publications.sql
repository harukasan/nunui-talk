-- The threads of nunui-verse that the owner made public, for anyone to read
-- without signing in (server/src/models/verse/publications.ts). Deleting the row
-- ends it.
CREATE TABLE verse_publications (
  -- The first post of the thread.
  root_id INTEGER PRIMARY KEY REFERENCES verse_posts (id),
  -- What the URL has. Nobody can guess it.
  token TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  published_at INTEGER NOT NULL
) STRICT;

-- The posts of those threads that the owner decided on. A reply that came later
-- has no row, and is not public.
CREATE TABLE verse_published_posts (
  post_id INTEGER PRIMARY KEY REFERENCES verse_posts (id),
  root_id INTEGER NOT NULL REFERENCES verse_publications (root_id) ON DELETE CASCADE,
  -- 0 for one that the owner left out: the page says that there is a post.
  shown INTEGER NOT NULL CHECK (shown IN (0, 1))
) STRICT;
CREATE INDEX verse_published_posts_by_thread ON verse_published_posts (root_id);
