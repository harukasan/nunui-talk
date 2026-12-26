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
  -- The conversation (a UUID): the events of a nui with no long pause between
  -- them, so also what a game that the reply started heard and said.
  conversation_id TEXT NOT NULL,
  -- One exchange in it, from what the speaker said to the whole reply (`turn` of
  -- NuiEvent). Null for what the code did on its own, such as listen.
  exchange_id TEXT,
  -- How far an exchange came that failed on the way ("heard", "speech"), or null.
  stage TEXT,
  -- The rest of the NuiEvent as JSON. Of a skill that ran, only the name and
  -- the version: the store of the skills keeps the code.
  event TEXT NOT NULL
) STRICT;

CREATE INDEX events_by_nui ON events (nui_id, at);
CREATE INDEX events_by_conversation ON events (conversation_id);

-- An exchange is one row, so what comes later in it replaces what came before.
-- That a tap stopped the nui in it is a row of its own.
CREATE UNIQUE INDEX events_by_exchange ON events (exchange_id) WHERE route <> 'stopped';
