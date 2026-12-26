import type { NuiEvent, StoredEvent } from "../dashboard/event";
import { STOPPED_ROUTE } from "../dashboard/recall";

// The episodes in the long-term memory (D1): what was said when somebody came to
// talk, and what the nui ran. The tables are in server/migrations.

// How long it is quiet between two episodes.
export const QUIET_MS = 15 * 60 * 1000;
// The most talks in one episode, for when it is never quiet, as at an exhibition.
export const MAX_TALKS = 40;

// The routes of what the code did on its own. The other events are talks.
const CODE_ROUTES = new Set(["GET /v1/hear", "POST /v1/ask", "POST /v1/fix", "code say", STOPPED_ROUTE]);

// An event with the id of its episode, once it is cut.
export type EpisodeEvent = StoredEvent & { episodeId: string | null };

type Utterance = { at: number; speaker: "person" | "nui"; text: string };
type Program = { at: number; code: string | null; skillName: string | null; skillVersion: number | null };

// Cuts the events of a nui, in their order, where it was quiet. What the code did
// stays with the talk before it. Events cut before keep their episode. `open` is
// the last one, if more may still come to it: when it was not quiet until `until`,
// or that is null.
export function cut(events: EpisodeEvent[], until: number | null): { over: EpisodeEvent[][]; open: EpisodeEvent[] } {
  const episodes: EpisodeEvent[][] = [];
  let talks = 0;
  let before: EpisodeEvent | undefined;
  for (const event of events) {
    const talk = !CODE_ROUTES.has(event.route);
    if (
      !before ||
      event.episodeId !== before.episodeId ||
      (event.episodeId === null && (event.at - before.at >= QUIET_MS || (talk && talks === MAX_TALKS)))
    ) {
      episodes.push([]);
      talks = 0;
    }
    if (talk) talks++;
    episodes.at(-1)!.push(event);
    before = event;
  }
  const over = !before || before.episodeId !== null || (until !== null && until - before.at >= QUIET_MS);
  return { open: over ? [] : episodes.pop()!, over: episodes };
}

// Writes episodes, each with the events that share its id. They are all written
// or none, and writing one again replaces it. `stopped` are the turns that a tap
// cut off, and `moved` the former ids of nuis, whose episodes go to their new ids.
export async function writeEpisodes(
  db: D1Database,
  episodes: { id: string; events: NuiEvent[] }[],
  stopped: Set<string>,
  moved: { former: string; device_id: string }[],
): Promise<void> {
  const rows = episodes.map(({ id, events }) => ({ id, nuiId: events[0].deviceId, at: events[0].at, ...remember(events, stopped) }));
  // One statement for all the rows, since each one counts to the limit of an
  // invocation.
  const kept = JSON.stringify(rows.filter((row) => row.utterances.length + row.programs.length > 0));
  await db.batch([
    db
      .prepare("DELETE FROM episodes WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(episodes.map(({ id }) => id))),
    db
      .prepare(
        `INSERT INTO episodes (id, nui_id, started_at)
         SELECT value ->> 'id', value ->> 'nuiId', value ->> 'at' FROM json_each(?)`,
      )
      .bind(kept),
    db
      .prepare(
        `INSERT INTO utterances (episode_id, seq, at, speaker, text)
         SELECT e.value ->> 'id', u.value ->> 'seq', u.value ->> 'at', u.value ->> 'speaker', u.value ->> 'text'
         FROM json_each(?) AS e, json_each(e.value, '$.utterances') AS u`,
      )
      .bind(kept),
    db
      .prepare(
        `INSERT INTO programs (episode_id, seq, at, code, skill_name, skill_version)
         SELECT e.value ->> 'id', p.value ->> 'seq', p.value ->> 'at', p.value ->> 'code',
           p.value ->> 'skillName', p.value ->> 'skillVersion'
         FROM json_each(?) AS e, json_each(e.value, '$.programs') AS p`,
      )
      .bind(kept),
    db
      .prepare(
        `UPDATE episodes SET nui_id = moved.value ->> 'device_id' FROM json_each(?) AS moved
         WHERE nui_id = moved.value ->> 'former'`,
      )
      .bind(JSON.stringify(moved)),
  ]);
}

// What is remembered of the events: who said what, and what the nui ran, in one
// order. How a reply came about (its stages and times, what the code asked the
// LLM, an error) is not.
function remember(events: NuiEvent[], stopped: Set<string>) {
  const items: (Utterance | Program)[] = [];
  const say = (at: number, speaker: "person" | "nui", text: string | undefined) => {
    if (text) items.push({ at, speaker, text });
  };
  for (const { at, route, transcript, speech, said, code, skill, skillVersion, handedBack, turn } of events) {
    switch (route) {
      case "GET /v1/hear":
        say(at, "person", transcript);
        break;
      case "code say":
        say(at, "nui", said?.join("\n"));
        break;
      case "POST /v1/fix": {
        // The code that runs in place of the one that failed.
        const failed = items.findLastIndex((item) => "code" in item);
        if (code && failed >= 0) items.splice(failed, 1);
        if (code) items.push({ at, code, skillName: null, skillVersion: null });
        break;
      }
      case "POST /v1/ask":
      case STOPPED_ROUTE:
        break;
      default:
        // Nothing was heard, so the nui only said so.
        if (!transcript) break;
        // What the code passed on with think was heard by its listen before.
        if (!handedBack) say(at, "person", transcript);
        say(at, "nui", speech);
        // A tap while the nui spoke, so what it would have run was dropped.
        if (turn && stopped.has(turn)) break;
        if (skill) items.push({ at, code: null, skillName: skill, skillVersion: skillVersion ?? null });
        else if (code) items.push({ at, code, skillName: null, skillVersion: null });
    }
  }
  const numbered = items.map((item, i) => ({ ...item, seq: i + 1 }));
  return {
    utterances: numbered.filter((item) => "speaker" in item),
    programs: numbered.filter((item) => "code" in item),
  };
}

// What was said and run goes with the episodes.
export async function deleteEpisodes(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM episodes").run();
}
