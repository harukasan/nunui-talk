import type { NuiEvent, StoredEvent } from "../conversation/event";
import { SKILL_CODING_JOB_ROUTE, SKILL_ENDED_ROUTE, SKILL_STARTED_ROUTE, STOPPED_ROUTE, WEB_SEARCH_ROUTE } from "../conversation/recall";

// The episodes in the long-term memory (D1): what was said when somebody came to
// talk, and what the nui ran. The tables are in server/migrations.

// How long it is quiet between two episodes.
export const QUIET_MS = 15 * 60 * 1000;
// The most talks in one episode, for when it is never quiet, as at an exhibition.
export const MAX_TALKS = 40;

// The most to give D1 in one value, in bytes of UTF-8. It takes up to 2,000,000,
// also in a row, and the store may hold an event that is longer.
const VALUE_BYTES = 1_000_000;

// The routes of what the code did on its own. The other events are talks.
const CODE_ROUTES = new Set([
  "GET /v1/hear",
  "POST /v1/ask",
  "POST /v1/fix",
  "code say",
  WEB_SEARCH_ROUTE,
  STOPPED_ROUTE,
  SKILL_STARTED_ROUTE,
  SKILL_ENDED_ROUTE,
  SKILL_CODING_JOB_ROUTE,
]);

// An event with the id of its episode, once it is cut.
export type EpisodeEvent = StoredEvent & { episodeId: string | null };

type Utterance = { at: number; speaker: "person" | "nui"; text: string };
type Program = { at: number; code: string | null; skill_name: string | null; skill_version: number | null };

// Cuts the events of a nui, in their order, where it was quiet. What the code did
// stays with the talk before it. Events cut before keep their episode. `open` is
// the last one, if more may still come to it: when it was not cut before and it was
// not quiet until `until`, or when that is null, for events that go on unread.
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
  const over = !before || (until !== null && (before.episodeId !== null || until - before.at >= QUIET_MS));
  return { open: over ? [] : episodes.pop()!, over: episodes };
}

// Writes episodes, each with the events that share its id. They are all written
// or none, and writing one again replaces it. `moved` are the former ids of nuis,
// whose episodes go to their new ids.
export async function writeEpisodes(
  db: D1Database,
  episodes: { id: string; events: NuiEvent[] }[],
  moved: { former: string; device_id: string }[],
): Promise<void> {
  const kept: object[] = [];
  const utterances: object[] = [];
  const programs: object[] = [];
  for (const { id, events } of episodes) {
    const items = remember(events);
    if (items.length === 0) continue;
    kept.push({ id, nui_id: events[0].deviceId, started_at: events[0].at });
    for (const [i, item] of items.entries()) {
      ("speaker" in item ? utterances : programs).push({ episode_id: id, seq: i + 1, ...item });
    }
  }
  await db.batch([
    db
      .prepare("DELETE FROM episodes WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(episodes.map(({ id }) => id))),
    ...inserts(db, "episodes", ["id", "nui_id", "started_at"], kept),
    ...inserts(db, "utterances", ["episode_id", "seq", "at", "speaker", "text"], utterances),
    ...inserts(db, "programs", ["episode_id", "seq", "at", "code", "skill_name", "skill_version"], programs),
    db
      .prepare(
        `UPDATE episodes SET nui_id = moved.value ->> 'device_id' FROM json_each(?) AS moved
         WHERE nui_id = moved.value ->> 'former'`,
      )
      .bind(JSON.stringify(moved)),
  ]);
}

// As few statements as the rows fit in, since each one counts to the limit of an
// invocation.
function inserts(db: D1Database, table: string, columns: string[], rows: object[]): D1PreparedStatement[] {
  const values: string[][] = [];
  let size = Infinity;
  for (const row of rows) {
    const json = JSON.stringify(row);
    size += bytes(json) + 1;
    if (size > VALUE_BYTES) {
      values.push([]);
      size = bytes(json);
    }
    values.at(-1)!.push(json);
  }
  return values.map((value) =>
    db
      .prepare(
        `INSERT INTO ${table} (${columns.join(", ")})
         SELECT ${columns.map((column) => `value ->> '${column}'`).join(", ")} FROM json_each(?)`,
      )
      .bind(`[${value.join(",")}]`),
  );
}

function bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

// The parts of a text that each fit in a value, as JSON too: only one if it does.
function parts(text: string): string[] {
  if (bytes(JSON.stringify(text)) <= VALUE_BYTES) return [text];
  let middle = text.length >> 1;
  // Not between the two halves of a character.
  if (/[\uDC00-\uDFFF]/.test(text[middle]) && /[\uD800-\uDBFF]/.test(text[middle - 1])) middle--;
  return [...parts(text.slice(0, middle)), ...parts(text.slice(middle))];
}

// What is remembered of the events: who said what, and what the nui ran, in one
// order. How a reply came about (its stages and times, what the code asked the
// LLM, an error) is not. What is too long for one row goes on in the next.
export function remember(events: NuiEvent[]): (Utterance | Program)[] {
  const items: (Utterance | Program)[] = [];
  const say = (at: number, speaker: "person" | "nui", text: string | undefined) => {
    if (text) items.push({ at, speaker, text });
  };
  for (const { at, route, transcript, speech, said, code, skill, skillVersion, handedBack } of events) {
    switch (route) {
      case "GET /v1/hear":
        say(at, "person", transcript);
        break;
      case "code say":
        say(at, "nui", said?.join("\n"));
        break;
      case "POST /v1/fix": {
        // The code that runs in place of the one that failed. One that failed in an
        // episode before had run for long, so it stays.
        const failed = items.findLastIndex((item) => "code" in item);
        if (code && failed >= 0) items.splice(failed, 1);
        if (code) items.push({ at, code, skill_name: null, skill_version: null });
        break;
      }
      case "POST /v1/ask":
      case WEB_SEARCH_ROUTE:
      case STOPPED_ROUTE:
      case SKILL_STARTED_ROUTE:
      case SKILL_ENDED_ROUTE:
      case SKILL_CODING_JOB_ROUTE:
        break;
      default:
        // Nothing was heard, so the nui only said so.
        if (!transcript) break;
        // What the code passed on with think was heard by its listen before.
        if (!handedBack) say(at, "person", transcript);
        say(at, "nui", speech);
        // Also when a tap cut off the turn: the nui does not tell whether that was
        // before the code ran or in the middle of it.
        if (skill) items.push({ at, code: null, skill_name: skill, skill_version: skillVersion ?? null });
        else if (code) items.push({ at, code, skill_name: null, skill_version: null });
    }
  }
  return items.flatMap((item): (Utterance | Program)[] => {
    if ("speaker" in item) return parts(item.text).map((text) => ({ ...item, text }));
    return item.code === null ? [item] : parts(item.code).map((code) => ({ ...item, code }));
  });
}

// What was said and run goes with the episodes.
export async function deleteEpisodes(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM episodes").run();
}
