import { dateOf } from "../memory/search";
import { NOTES_FILE } from "../skill-coding-job/files";
import { codingJobSource, episodeSource } from "./page";

// What the Wiki is written from, as text for the LLM: the episodes of a nui, and
// the notes of its coding jobs.

// The most characters, and the most episodes, that one pass reads. An episode that
// is longer goes alone, cut.
const PASS_CHARS = 30_000;
const PASS_EPISODES = 20;
const PASS_JOBS = 5;
// The most characters of one text. What the person said tells more.
const PERSON_CHARS = 1000;
const NUI_CHARS = 200;
// The most episodes that a search finds.
const MAX_FOUND = 10;

const JST_MS = 9 * 60 * 60 * 1000;

export interface Records {
  // The numbers of what is in the text.
  numbers: number[];
  // The days of it in Japan, as the titles of the schedule.
  days: string[];
  text: string;
}

type Item = { number: number; started_at: number; at: number; kind: "person" | "nui" | "code" | "skill"; text: string; name: string | null };

const clip = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars)}…` : text);

// What the nui said, as it is read rather than as its chip says it.
const plain = (speech: string) => speech.replace(/<NUM[KS]? VAL=([^ >]+)[^>]*>/g, "$1").replaceAll("/", "");

function lineOf({ kind, text, name }: Item): string {
  switch (kind) {
    case "person":
      return `相手（${name ?? "だれかはわからない"}）: ${clip(text, PERSON_CHARS)}`;
    case "nui":
      return `ぬい: ${clip(plain(text), NUI_CHARS)}`;
    case "skill":
      return `（わざ「${text}」を動かした）`;
    case "code":
      return "（その場で書いたプログラムを動かした）";
  }
}

// What was said and run in the nui's episodes, in the order of the episodes.
const ITEMS = `
  SELECT w.number, e.started_at, i.at, i.kind, i.text, p.name FROM wiki_episodes AS w JOIN episodes AS e ON e.id = w.episode_id
  JOIN (
    SELECT episode_id, seq, at, speaker AS kind, text, person_id FROM utterances
    UNION ALL
    SELECT episode_id, seq, at, CASE WHEN code IS NULL THEN 'skill' ELSE 'code' END, COALESCE(skill_name, ''), NULL FROM programs
  ) AS i ON i.episode_id = e.id
  LEFT JOIN speaker_identification_people AS p ON p.id = i.person_id`;

const dayOf = (at: number) => new Date(at + JST_MS).toISOString().slice(0, 10);

// The texts of the episodes, by their numbers. One that goes on past midnight tells
// where the next day begins.
function episodeTexts(items: Item[]): Map<number, Entry[1]> {
  const texts = new Map<number, Entry[1]>();
  for (const item of items) {
    const day = dayOf(item.at);
    const known = texts.get(item.number);
    if (!known) {
      texts.set(item.number, { days: [day], text: `## ${episodeSource(item.number)} ${dateOf(item.at)}\n${lineOf(item)}` });
    } else if (known.text.length < PASS_CHARS) {
      if (day !== known.days.at(-1)) {
        known.days.push(day);
        known.text += `\n（ここから ${dateOf(item.at)}）`;
      }
      known.text += `\n${lineOf(item)}`;
    }
  }
  for (const known of texts.values()) known.text = clip(known.text, PASS_CHARS);
  return texts;
}

// The nuis with something that the Wiki was not written from yet or with pages that
// were not tidied, null for one without a client certificate.
export async function nuisWithNews(db: D1Database): Promise<(string | null)[]> {
  const { results } = await db
    .prepare(
      `SELECT COALESCE(e.nui_id, '') AS nui_id FROM episodes AS e LEFT JOIN wiki_episodes AS w ON w.episode_id = e.id WHERE w.read_at IS NULL
       UNION
       SELECT j.nui_id FROM skill_coding_jobs AS j JOIN skill_coding_job_files AS f ON f.skill_coding_job_id = j.id AND f.path = ?
       LEFT JOIN wiki_coding_jobs AS w ON w.skill_coding_job_id = j.id
       WHERE j.ended_at IS NOT NULL AND trim(f.content) <> '' AND w.read_at IS NULL
       UNION
       SELECT nui_id FROM wiki_pages WHERE kind = 'topic' AND tidied_at IS NULL
       ORDER BY nui_id`,
    )
    .bind(NOTES_FILE)
    .all<{ nui_id: string }>();
  return results.map(({ nui_id }) => nui_id || null);
}

// An episode as the owner reads it, all of what was said.
export interface Talk {
  at: number;
  items: { kind: Item["kind"]; text: string; name: string | null }[];
}

// What was noted while making a skill.
export interface SkillNotes {
  name: string;
  state: string;
  at: number;
  notes: string;
}

export class WikiRecords {
  constructor(
    private readonly db: D1Database,
    private readonly nuiId: string | null,
  ) {}

  // The oldest episodes that the Wiki was not written from yet, or null.
  async nextEpisodes(): Promise<Records | null> {
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO wiki_episodes (episode_id) SELECT id FROM episodes AS e
         WHERE nui_id IS ?1 AND NOT EXISTS (SELECT 1 FROM wiki_episodes WHERE episode_id = e.id) ORDER BY started_at, id`,
      )
      .bind(this.nuiId)
      .run();
    const { results } = await this.db
      .prepare(
        `${ITEMS} WHERE w.number IN (
           SELECT w.number FROM wiki_episodes AS w JOIN episodes AS e ON e.id = w.episode_id
           WHERE e.nui_id IS ?1 AND w.read_at IS NULL ORDER BY e.started_at, w.number LIMIT ?2)
         ORDER BY e.started_at, w.number, i.seq`,
      )
      .bind(this.nuiId, PASS_EPISODES)
      .all<Item>();
    return recordsOf(fitting([...episodeTexts(results)]));
  }

  // What a page names as [会話12].
  async talk(number: number): Promise<Talk | null> {
    const { results } = await this.db.prepare(`${ITEMS} WHERE w.number = ?1 AND e.nui_id IS ?2 ORDER BY i.seq`).bind(number, this.nuiId).all<Item>();
    if (results.length === 0) return null;
    return {
      at: results[0].started_at,
      // The code itself is on the conversation page.
      items: results.map(({ kind, text, name }) => ({ kind, text: kind === "nui" ? plain(text) : text, name })),
    };
  }

  // What a page names as [わざづくり3].
  async notes(number: number): Promise<SkillNotes | null> {
    return this.db
      .prepare(
        `SELECT j.name, j.state, j.ended_at AS at, f.content AS notes FROM wiki_coding_jobs AS w
         JOIN skill_coding_jobs AS j ON j.id = w.skill_coding_job_id
         JOIN skill_coding_job_files AS f ON f.skill_coding_job_id = j.id AND f.path = ?3
         WHERE w.number = ?1 AND j.nui_id = ?2`,
      )
      .bind(number, this.nuiId ?? "", NOTES_FILE)
      .first<SkillNotes>();
  }

  // The episodes with the most of the words, and the newer of the same.
  async findEpisodes(words: string[]): Promise<Records | null> {
    const { results: found } = await this.db
      .prepare(
        `SELECT w.number, COUNT(DISTINCT q.value) AS words FROM wiki_episodes AS w JOIN episodes AS e ON e.id = w.episode_id
         JOIN utterances AS u ON u.episode_id = e.id JOIN json_each(?2) AS q ON instr(u.text, q.value) > 0
         WHERE e.nui_id IS ?1 GROUP BY w.number ORDER BY words DESC, e.started_at DESC LIMIT ?3`,
      )
      .bind(this.nuiId, JSON.stringify(words.filter((word) => word !== "")), MAX_FOUND)
      .all<{ number: number }>();
    if (found.length === 0) return null;
    const { results } = await this.db
      .prepare(`${ITEMS} WHERE w.number IN (SELECT value FROM json_each(?)) ORDER BY e.started_at, w.number, i.seq`)
      .bind(JSON.stringify(found.map(({ number }) => number)))
      .all<Item>();
    const texts = episodeTexts(results);
    // The best ones that fit, in the order of the time.
    const taken = new Map(fitting(found.flatMap(({ number }): Entry[] => (texts.has(number) ? [[number, texts.get(number)!]] : []))));
    return recordsOf([...texts].filter(([number]) => taken.has(number)));
  }

  // The notes of the oldest jobs that ended and that the Wiki was not written from
  // yet, also of those that made no skill, or null.
  async nextCodingJobs(): Promise<Records | null> {
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO wiki_coding_jobs (skill_coding_job_id) SELECT j.id FROM skill_coding_jobs AS j
         JOIN skill_coding_job_files AS f ON f.skill_coding_job_id = j.id AND f.path = ?2
         WHERE j.nui_id = ?1 AND j.ended_at IS NOT NULL AND trim(f.content) <> ''
           AND NOT EXISTS (SELECT 1 FROM wiki_coding_jobs WHERE skill_coding_job_id = j.id) ORDER BY j.ended_at, j.id`,
      )
      .bind(this.nuiId ?? "", NOTES_FILE)
      .run();
    const { results } = await this.db
      .prepare(
        `SELECT w.number, j.name, j.state, j.ended_at, f.content FROM wiki_coding_jobs AS w
         JOIN skill_coding_jobs AS j ON j.id = w.skill_coding_job_id
         JOIN skill_coding_job_files AS f ON f.skill_coding_job_id = j.id AND f.path = ?2
         WHERE j.nui_id = ?1 AND w.read_at IS NULL ORDER BY j.ended_at, w.number LIMIT ?3`,
      )
      .bind(this.nuiId ?? "", NOTES_FILE, PASS_JOBS)
      .all<{ number: number; name: string; state: string; ended_at: number; content: string }>();
    return recordsOf(
      fitting(
        results.map(({ number, name, state, ended_at, content }) => {
          const head = `## ${codingJobSource(number)} ${dateOf(ended_at)} わざ「${name}」${state === "done" ? "" : "（わざはできなかった）"}`;
          return [number, { days: [], text: clip(`${head}\n${content}`, PASS_CHARS) }];
        }),
      ),
    );
  }
}

// The text of a record by its number, and the days of it, none for the notes.
type Entry = [number: number, { days: string[]; text: string }];

// The first of the texts that fit in a pass, at least one.
function fitting(texts: Entry[]): Entry[] {
  const taken: Entry[] = [];
  let chars = 0;
  for (const entry of texts) {
    chars += entry[1].text.length;
    if (taken.length > 0 && chars > PASS_CHARS) break;
    taken.push(entry);
  }
  return taken;
}

function recordsOf(texts: Entry[]): Records | null {
  if (texts.length === 0) return null;
  return {
    numbers: texts.map(([number]) => number),
    days: [...new Set(texts.flatMap(([, { days }]) => days))],
    text: texts.map(([, { text }]) => text).join("\n\n"),
  };
}
