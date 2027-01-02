import type { NuiEvent, StoredEvent } from "../conversation/event";
import type { Feelings } from "../conversation/feelings";
import { SKILL_CODING_JOB_ROUTE, SKILL_ENDED_ROUTE, SKILL_STARTED_ROUTE, STOPPED_ROUTE, WEB_SEARCH_ROUTE } from "../conversation/recall";
import { personWhoSaid } from "../speaker-identification/voices";
import { deleteTalkPages } from "../wiki/nui-wiki";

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

// `person_id` is who said it, if the voice was known.
type Utterance = { at: number; speaker: "person" | "nui"; text: string; person_id?: number | null; feelings?: Feelings };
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
// or none, and writing one again replaces what was said and run. The episode itself
// stays then, as the pages of the Wiki are kept with it.
export async function writeEpisodes(db: D1Database, episodes: { id: string; events: NuiEvent[] }[]): Promise<void> {
  const kept: { id: string; nui_id: string | null; started_at: number }[] = [];
  const utterances: object[] = [];
  const feelings: object[] = [];
  const programs: object[] = [];
  for (const { id, events } of episodes) {
    const items = remember(events);
    if (items.length === 0) continue;
    kept.push({ id, nui_id: events[0].deviceId, started_at: events[0].at });
    for (const [i, item] of items.entries()) {
      const place = { episode_id: id, seq: i + 1 };
      if (!("speaker" in item)) {
        programs.push({ ...place, ...item });
        continue;
      }
      const { feelings: felt, ...utterance } = item;
      utterances.push({ ...place, ...utterance });
      if (felt) feelings.push({ ...place, ...feelingsRow(felt) });
    }
  }
  const ids = JSON.stringify(episodes.map(({ id }) => id));
  await db.batch([
    // One of which nothing is left to remember goes.
    db
      .prepare("DELETE FROM episodes WHERE id IN (SELECT value FROM json_each(?1)) AND id NOT IN (SELECT value FROM json_each(?2))")
      .bind(ids, JSON.stringify(kept.map(({ id }) => id))),
    ...["utterances", "programs"].map((table) => db.prepare(`DELETE FROM ${table} WHERE episode_id IN (SELECT value FROM json_each(?))`).bind(ids)),
    ...inserts(db, "episodes", ["id", "nui_id", "started_at"], kept, {}, "WHERE true ON CONFLICT (id) DO UPDATE SET nui_id = excluded.nui_id, started_at = excluded.started_at"),
    ...inserts(db, "utterances", ["episode_id", "seq", "at", "speaker", "text", "person_id"], utterances, {
      // Nobody, when the person was deleted since.
      person_id: "(SELECT id FROM speaker_identification_people WHERE id = value ->> 'person_id')",
    }),
    ...inserts(db, "utterance_feelings", ["episode_id", "seq", "feeling", "mood", "brightness", "energy", "version", "probabilities"], feelings),
    ...inserts(db, "programs", ["episode_id", "seq", "at", "code", "skill_name", "skill_version"], programs),
  ]);
}

function feelingsRow({ feeling, mood, feelingsReading: reading }: Feelings): object {
  return {
    feeling,
    mood,
    brightness: reading?.brightness ?? null,
    energy: reading?.energy ?? null,
    version: reading?.version ?? 1,
    probabilities: reading ? JSON.stringify({ feeling: reading.feeling, mood: reading.mood }) : null,
  };
}

// As few statements as the rows fit in, since each one counts to the limit of an
// invocation. A column has the value of that name in the row, or what its SQL in
// `sql` makes of the row. `end` goes at the end of each statement.
function inserts(db: D1Database, table: string, columns: string[], rows: object[], sql: Record<string, string> = {}, end = ""): D1PreparedStatement[] {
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
         SELECT ${columns.map((column) => sql[column] ?? `value ->> '${column}'`).join(", ")} FROM json_each(?) ${end}`,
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
  const say = (at: number, speaker: "person" | "nui", text: string | undefined, more: Pick<Utterance, "person_id" | "feelings"> = {}) => {
    if (text) items.push({ at, speaker, text, ...more });
  };
  for (const event of events) {
    const { at, route, transcript, speech, said, code, skill, skillVersion, handedBack, feeling, mood, feelingsReading } = event;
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
        if (!handedBack) {
          say(at, "person", transcript, {
            person_id: personWhoSaid(event),
            ...(feeling && mood && { feelings: { feeling, mood, feelingsReading } }),
          });
        }
        say(at, "nui", speech);
        // Also when a tap cut off the turn: the nui does not tell whether that was
        // before the code ran or in the middle of it.
        if (skill) items.push({ at, code: null, skill_name: skill, skill_version: skillVersion ?? null });
        else if (code) items.push({ at, code, skill_name: null, skill_version: null });
    }
  }
  return items.flatMap((item): (Utterance | Program)[] => {
    if ("speaker" in item) {
      const { feelings, ...utterance } = item;
      return parts(item.text).map((text, i) => ({ ...utterance, text, ...(feelings && i === 0 && { feelings }) }));
    }
    return item.code === null ? [item] : parts(item.code).map((code) => ({ ...item, code }));
  });
}

// What was said and run goes with the episodes, and so do the pages of the Wiki
// that were written from them.
export async function deleteEpisodes(db: D1Database): Promise<void> {
  await db.batch([deleteTalkPages(db), db.prepare("DELETE FROM episodes")]);
}
