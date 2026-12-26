-- Every event of the nuis (what was said, the replies, and the code), copied
-- from the dashboard's store, which keeps only the newest.
CREATE TABLE events (
  -- The id in the dashboard's store.
  id INTEGER PRIMARY KEY,
  -- The CN of the nui's client certificate, or null without one.
  nui_id TEXT,
  -- Milliseconds since the epoch.
  at INTEGER NOT NULL,
  -- Such as "GET /v1/live".
  route TEXT NOT NULL,
  -- The turn, whose stages ("heard", "speech") come before the whole reply,
  -- which has no stage.
  turn TEXT,
  stage TEXT,
  -- The whole NuiEvent as JSON, without the nui's id.
  event TEXT NOT NULL
) STRICT;

CREATE INDEX events_by_nui ON events (nui_id, at);
