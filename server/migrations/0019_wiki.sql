-- The Wiki: what the nui remembers, summarised on pages that the owner reads too.
-- An LLM writes it from the episodes and from the notes of the coding jobs
-- (server/src/jobs/wiki/). Times are milliseconds since the epoch.
CREATE TABLE wiki_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- "" for a nui without a client certificate, as in skills.
  nui_id TEXT NOT NULL,
  -- What it is written from, which never changes: the talks about a topic, what was
  -- looked up while making a skill, or the talks of one day.
  kind TEXT NOT NULL CHECK (kind IN ('topic', 'research', 'schedule')),
  -- Where it is, such as しらべたこと/天文. Only for finding it: nothing else names
  -- a page by it, so pages and whole directories move by changing it. A directory
  -- is there as long as a page is in it.
  directory TEXT NOT NULL,
  -- The pages link to each other by it, whatever directory they are in. The day of
  -- a day of the schedule, as 2026-08-25.
  title TEXT NOT NULL,
  -- What the page is about, in one line, for the list of the pages.
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- When a topic was tidied after it was last written from talks, or NULL until
  -- then.
  tidied_at INTEGER,
  UNIQUE (nui_id, title)
) STRICT;

-- The other names of what a page is about, to find it by.
CREATE TABLE wiki_page_names (
  page_id INTEGER NOT NULL REFERENCES wiki_pages (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  PRIMARY KEY (page_id, name)
) STRICT;

-- The text of a page after each change: the one with the highest number is the
-- page as it is.
CREATE TABLE wiki_page_versions (
  page_id INTEGER NOT NULL REFERENCES wiki_pages (id) ON DELETE CASCADE,
  -- Counted from 1 in each page.
  number INTEGER NOT NULL,
  -- Markdown. [会話12] and [わざづくり3] are the numbers of wiki_episodes and
  -- wiki_coding_jobs, and [[きなこ]] the title or a name of a page.
  body TEXT NOT NULL,
  written_by TEXT NOT NULL CHECK (written_by IN ('nui', 'owner')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, number)
) STRICT;

-- The episodes that the Wiki is written from, and the number that the pages call
-- each by.
CREATE TABLE wiki_episodes (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id TEXT NOT NULL UNIQUE REFERENCES episodes (id) ON DELETE CASCADE,
  -- When the pages were written from it, or NULL until then.
  read_at INTEGER
) STRICT;

-- The coding jobs whose notes the Wiki is written from, in the same way.
CREATE TABLE wiki_coding_jobs (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_coding_job_id TEXT NOT NULL UNIQUE REFERENCES skill_coding_jobs (id) ON DELETE CASCADE,
  read_at INTEGER
) STRICT;

-- What a page, in any of its versions, was written from.
CREATE TABLE wiki_page_episodes (
  page_id INTEGER NOT NULL REFERENCES wiki_pages (id) ON DELETE CASCADE,
  episode_number INTEGER NOT NULL REFERENCES wiki_episodes (number) ON DELETE CASCADE,
  PRIMARY KEY (page_id, episode_number)
) STRICT;
CREATE INDEX wiki_page_episodes_by_episode ON wiki_page_episodes (episode_number);

CREATE TABLE wiki_page_coding_jobs (
  page_id INTEGER NOT NULL REFERENCES wiki_pages (id) ON DELETE CASCADE,
  coding_job_number INTEGER NOT NULL REFERENCES wiki_coding_jobs (number) ON DELETE CASCADE,
  PRIMARY KEY (page_id, coding_job_number)
) STRICT;
CREATE INDEX wiki_page_coding_jobs_by_coding_job ON wiki_page_coding_jobs (coding_job_number);
