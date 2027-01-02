// The latest talks of all the nuis in the long-term memory, for the nui to think
// of something to write on nunui-verse. Those of the last minutes are not there
// yet.

export interface Said {
  at: number;
  speaker: "person" | "nui";
  text: string;
}

// An episode goes on for less than this.
const EPISODE_MS = 24 * 60 * 60 * 1000;
const MAX_ROWS = 400;

// What was said since then, episode by episode, oldest first: the newest that
// fits in so many characters.
export async function recentTalks(db: D1Database, since: number, maxChars: number): Promise<Said[]> {
  const { results } = await db
    .prepare(
      `SELECT u.at, u.speaker, replace(u.text, '/', '') AS text FROM episodes e JOIN utterances u ON u.episode_id = e.id
       WHERE e.started_at >= ?1 AND u.at >= ?2 ORDER BY e.started_at DESC, e.id, u.seq DESC LIMIT ?3`,
    )
    .bind(since - EPISODE_MS, since, MAX_ROWS)
    .all<Said>();
  let left = maxChars;
  const end = results.findIndex((said) => (left -= said.text.length) < 0);
  return (end === -1 ? results : results.slice(0, end)).reverse();
}
