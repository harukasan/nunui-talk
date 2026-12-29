import type { NuiEvent } from "../conversation/event";
import { bytes, remember, VALUE_BYTES } from "./episodes";

// A thing that was said or run in an episode.
export type Item = { seq: number; at: number; kind: "person" | "nui" | "code" | "skill"; text: string };
// An episode, with the places where each word is. `at` is the first time in it that
// is in the dates asked for.
export type Found = { id: string; at: number; words: Map<number, number[]> };
// The times to look in, from `since` until before `until`. An episode may go on
// past midnight, so each thing in it counts by its own time.
export type Times = { since: number; until: number };

// The long-term memory in D1 (episodes, utterances and programs), which the
// conversation store writes to and the search reads. The tables are in
// server/migrations.
export class EpisodeTables {
  constructor(private readonly db: D1Database) {}

  // Writes episodes, each with the events that share its id. They are all written
  // or none, and writing one again replaces it. `moved` are the former ids of nuis,
  // whose episodes go to their new ids.
  async write(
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
    const { db } = this;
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

  // What was said and run goes with the episodes.
  async deleteAll(): Promise<void> {
    await this.db.prepare("DELETE FROM episodes").run();
  }

  // The episodes of a nui with the words, each in any of its spellings, and when
  // `dated`, also the newest `limit` in which the person said something in the times.
  async find(
    nuiId: string | null,
    words: string[][],
    { since, until }: Times,
    dated: boolean,
    limit: number,
  ): Promise<{ episodes: Found[] }> {
    const texts = words.flatMap((spelled, word) => spelled.map((text) => ({ word, text })));
    const hits = this.db
      .prepare(
        `WITH items AS MATERIALIZED (
           SELECT u.episode_id, u.seq, u.at, lower(replace(u.text, '/', '')) AS text
           FROM episodes AS e JOIN utterances AS u ON u.episode_id = e.id
           WHERE e.nui_id IS ?1 AND e.started_at < ?3 AND u.at >= ?2 AND u.at < ?3
           UNION ALL
           SELECT p.episode_id, p.seq, p.at, lower(replace(COALESCE(p.skill_name, p.code), '/', ''))
           FROM episodes AS e JOIN programs AS p ON p.episode_id = e.id
           WHERE e.nui_id IS ?1 AND e.started_at < ?3 AND p.at >= ?2 AND p.at < ?3
         )
         SELECT items.episode_id AS id, MIN(items.at) AS at, word.value ->> 'word' AS word, json_group_array(DISTINCT items.seq) AS seqs
         FROM items JOIN json_each(?4) AS word ON instr(items.text, word.value ->> 'text') > 0
         GROUP BY items.episode_id, word.value ->> 'word'`,
      )
      .bind(nuiId, since, until, JSON.stringify(texts));
    const inDates = this.db
      .prepare(
        `SELECT u.episode_id AS id, MIN(u.at) AS at, NULL AS word, NULL AS seqs
         FROM episodes AS e JOIN utterances AS u ON u.episode_id = e.id
         WHERE e.nui_id IS ?1 AND e.started_at < ?3 AND u.at >= ?2 AND u.at < ?3 AND u.speaker = 'person'
         GROUP BY u.episode_id ORDER BY 2 DESC LIMIT ?4`,
      )
      .bind(nuiId, since, until, limit);
    const results = await this.db.batch<{ id: string; at: number; word: number | null; seqs: string | null }>([
      ...(texts.length > 0 ? [hits] : []),
      ...(dated ? [inDates] : []),
    ]);
    const episodes = new Map<string, Found>();
    for (const { id, at, word, seqs } of results.flatMap((result) => result.results)) {
      const found = episodes.get(id) ?? { id, at, words: new Map() };
      found.at = Math.min(found.at, at);
      if (word !== null) found.words.set(word, JSON.parse(seqs!) as number[]);
      episodes.set(id, found);
    }
    return { episodes: [...episodes.values()] };
  }

  // What is in the episodes. Of the others only what the person said. The texts of
  // the others and the programs are cut to `chars`.
  async items(found: string[], others: string[], chars: { text: number; code: number }): Promise<Map<string, Item[]>> {
    const items = new Map<string, Item[]>();
    if (found.length + others.length === 0) return items;
    const { results } = await this.db
      .prepare(
        `SELECT episode_id, seq, at, speaker AS kind, text FROM utterances
         WHERE episode_id IN (SELECT value FROM json_each(?1))
         UNION ALL
         SELECT episode_id, seq, at, speaker, substr(text, 1, ?3) FROM utterances
         WHERE speaker = 'person' AND episode_id IN (SELECT value FROM json_each(?2))
         UNION ALL
         SELECT episode_id, seq, at, iif(code IS NULL, 'skill', 'code'), COALESCE(skill_name, substr(code, 1, ?4)) FROM programs
         WHERE episode_id IN (SELECT value FROM json_each(?1))
         ORDER BY episode_id, seq`,
      )
      // One more, to tell that it was cut.
      .bind(JSON.stringify(found), JSON.stringify(others), chars.text + 1, chars.code + 1)
      .all<Item & { episode_id: string }>();
    for (const { episode_id, ...item } of results) {
      if (!items.has(episode_id)) items.set(episode_id, []);
      items.get(episode_id)!.push(item);
    }
    return items;
  }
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
