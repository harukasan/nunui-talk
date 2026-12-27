import { z } from "zod";
import { toHiragana } from "../aquestalk/normalize";
import { cut, type EpisodeEvent, remember } from "./episodes";

// Looks for episodes in the long-term memory by words and dates, as text for the
// LLM. It reads every text of the nui, as there are only some ten thousand a year.

// What the LLM asks for. The dates are days in Japan, and `to` is included.
export const MemoryQuery = z.object({
  words: z.array(z.string()),
  from: z.iso.date().nullable(),
  to: z.iso.date().nullable(),
});
export type MemoryQuery = z.infer<typeof MemoryQuery>;

// The most words to look for, and episodes to show in full.
const MAX_WORDS = 16;
const MAX_FOUND = 8;
// The most other episodes of the same dates, each in one line.
const MAX_OTHERS = 40;
// How much is shown around what was found, and of one episode.
const AROUND = 2;
const EPISODE_LINES = 12;
// The most characters of one text, of a program and of the whole, so that the
// reply stays fast.
const TEXT_CHARS = 200;
const CODE_CHARS = 1500;
const TOTAL_CHARS = 6000;

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_MS = 9 * 60 * 60 * 1000;

export const NOTHING_FOUND = "記憶は見つかりませんでした。";

// A thing that was said or run in an episode.
type Item = { seq: number; kind: "person" | "nui" | "code" | "skill"; text: string };
// An episode, with the places where each word is.
type Found = { id: string; startedAt: number; words: Map<number, number[]> };

export interface MemorySources {
  db: D1Database;
  // The events of the nui that are not in D1 yet, oldest first.
  notMoved(): Promise<EpisodeEvent[]>;
}

// Long vowels as the nui's lines have them (がっこう is がっこー there).
export function longVowels(kana: string): string {
  return kana
    .replace(/おう/g, "おー")
    .replace(/([えけせてねへめれげぜでべぺ])い/g, "$1ー")
    .replace(/([おこそとのほもよろごぞどぼぽょ])[うお]/g, "$1ー")
    .replace(/([うくすつぬふむゆるぐずぶぷゅ])う/g, "$1ー")
    .replace(/ぢ/g, "じ")
    .replace(/づ/g, "ず");
}

// The ways a word may be written in the texts, or none for one that is in nearly
// every text. The kanji for a word is up to the LLM.
export function spellings(word: string): string[] {
  const plain = flat(word.normalize("NFKC")).replace(/\s/g, "");
  if (plain === "" || /^[ぁ-ゖァ-ヶー]$/.test(plain)) return [];
  const hiragana = toHiragana(plain);
  const katakana = plain.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  return [...new Set([plain, hiragana, katakana, longVowels(hiragana)])];
}

// A text without the marks between the phrases of the nui's lines. The query
// below does the same in SQL.
function flat(text: string): string {
  return text.replaceAll("/", "").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

// The episodes that fit best, oldest first, and what else was said in those days.
export async function searchMemory(sources: MemorySources, nuiId: string | null, query: MemoryQuery): Promise<string> {
  const words = query.words.map(spellings).filter((texts) => texts.length > 0).slice(0, MAX_WORDS);
  const dated = query.from !== null || query.to !== null;
  if (words.length === 0 && !dated) return "探す言葉か時期を書いてください。";
  const since = query.from === null ? 0 : startOf(query.from);
  const until = query.to === null ? Number.MAX_SAFE_INTEGER : startOf(query.to) + DAY_MS;

  const [stored, recent] = await Promise.allSettled([
    findStored(sources.db, nuiId, words, since, until, dated),
    sources.notMoved().then((events) => findRecent(events, words, since, until)),
  ]);
  if (recent.status === "rejected") console.warn({ memoryNotMoved: String(recent.reason) });
  const items = recent.status === "fulfilled" ? recent.value.items : new Map<string, Item[]>();
  // An episode may be in both, just as it is moved.
  const all = new Map<string, Found>();
  for (const result of [stored, recent]) {
    if (result.status === "fulfilled") for (const found of result.value.episodes) all.set(found.id, found);
  }
  const { found, weights } = rank([...all.values()].filter((e) => e.words.size > 0));
  // Not that nothing was found, when D1 could not be read.
  if (stored.status === "rejected") {
    if (found.length === 0) throw stored.reason;
    console.warn({ memoryStored: String(stored.reason) });
  }
  const shown = new Set(found.map((e) => e.id));
  const others = dated
    ? [...all.values()].filter((e) => !shown.has(e.id)).sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_OTHERS)
    : [];
  if (found.length + others.length === 0) return NOTHING_FOUND;

  const missing = (episodes: Found[]) => episodes.map((e) => e.id).filter((id) => !items.has(id));
  for (const [id, stored] of await readItems(sources.db, missing(found), missing(others))) items.set(id, stored);
  return tell(found, others, items, weights);
}

// Midnight in Japan.
function startOf(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) - JST_MS;
}

async function findStored(
  db: D1Database,
  nuiId: string | null,
  words: string[][],
  since: number,
  until: number,
  dated: boolean,
): Promise<{ episodes: Found[] }> {
  const texts = words.flatMap((spelled, word) => spelled.map((text) => ({ word, text })));
  const hits = db
    .prepare(
      `WITH items AS MATERIALIZED (
         SELECT e.id, e.started_at, u.seq, lower(replace(u.text, '/', '')) AS text
         FROM episodes AS e JOIN utterances AS u ON u.episode_id = e.id
         WHERE e.nui_id IS ?1 AND e.started_at >= ?2 AND e.started_at < ?3
         UNION ALL
         SELECT e.id, e.started_at, p.seq, lower(replace(COALESCE(p.skill_name, p.code), '/', ''))
         FROM episodes AS e JOIN programs AS p ON p.episode_id = e.id
         WHERE e.nui_id IS ?1 AND e.started_at >= ?2 AND e.started_at < ?3
       )
       SELECT items.id, items.started_at, word.value ->> 'word' AS word, json_group_array(DISTINCT items.seq) AS seqs
       FROM items JOIN json_each(?4) AS word ON instr(items.text, word.value ->> 'text') > 0
       GROUP BY items.id, word.value ->> 'word'`,
    )
    .bind(nuiId, since, until, JSON.stringify(texts));
  const inDates = db
    .prepare(
      `SELECT id, started_at, NULL AS word, NULL AS seqs FROM episodes
       WHERE nui_id IS ? AND started_at >= ? AND started_at < ? ORDER BY started_at DESC LIMIT ?`,
    )
    .bind(nuiId, since, until, MAX_OTHERS + MAX_FOUND);
  const results = await db.batch<{ id: string; started_at: number; word: number | null; seqs: string | null }>([
    ...(texts.length > 0 ? [hits] : []),
    ...(dated ? [inDates] : []),
  ]);
  const episodes = new Map<string, Found>();
  for (const { id, started_at, word, seqs } of results.flatMap((result) => result.results)) {
    const found = episodes.get(id) ?? { id, startedAt: started_at, words: new Map() };
    if (word !== null) found.words.set(word, JSON.parse(seqs!) as number[]);
    episodes.set(id, found);
  }
  return { episodes: [...episodes.values()] };
}

// The same among the events that are not in D1 yet, with what is in them.
function findRecent(
  events: EpisodeEvent[],
  words: string[][],
  since: number,
  until: number,
): { episodes: Found[]; items: Map<string, Item[]> } {
  const { over, open } = cut(events, null);
  const episodes: Found[] = [];
  const items = new Map<string, Item[]>();
  for (const part of [...over, open]) {
    if (part.length === 0 || part[0].at < since || part[0].at >= until) continue;
    const said = remember(part).map((item, i): Item => {
      if ("speaker" in item) return { seq: i + 1, kind: item.speaker, text: item.text };
      return { seq: i + 1, kind: item.code === null ? "skill" : "code", text: item.code ?? item.skill_name! };
    });
    if (said.length === 0) continue;
    const found: Found = { id: part[0].episodeId ?? `event ${part[0].id}`, startedAt: part[0].at, words: new Map() };
    for (const [word, texts] of words.entries()) {
      const seqs = said.filter((item) => texts.some((text) => flat(item.text).includes(text))).map((item) => item.seq);
      if (seqs.length > 0) found.words.set(word, seqs);
    }
    episodes.push(found);
    items.set(found.id, said);
  }
  return { episodes, items };
}

// The episodes with the most of the words first, and the newer of the same. A
// word that is in few of them weighs more (去年 and ハムスター).
function rank(episodes: Found[]): { found: Found[]; weights: Map<number, number> } {
  const counts = new Map<number, number>();
  for (const { words } of episodes) for (const word of words.keys()) counts.set(word, (counts.get(word) ?? 0) + 1);
  const weights = new Map([...counts].map(([word, count]) => [word, Math.log(1 + episodes.length / count)]));
  const score = (e: Found) => [...e.words.keys()].reduce((sum, word) => sum + weights.get(word)!, 0);
  const scored = episodes.map((episode) => ({ episode, score: score(episode) }));
  scored.sort((a, b) => b.score - a.score || b.episode.startedAt - a.episode.startedAt);
  return { found: scored.slice(0, MAX_FOUND).map(({ episode }) => episode), weights };
}

// What is in the episodes, cut to what is shown. Of the others only what the
// person said.
async function readItems(db: D1Database, found: string[], others: string[]): Promise<Map<string, Item[]>> {
  const items = new Map<string, Item[]>();
  if (found.length + others.length === 0) return items;
  const { results } = await db
    .prepare(
      `SELECT episode_id, seq, speaker AS kind, substr(text, 1, ?3) AS text FROM utterances
       WHERE episode_id IN (SELECT value FROM json_each(?1))
         OR (speaker = 'person' AND episode_id IN (SELECT value FROM json_each(?2)))
       UNION ALL
       SELECT episode_id, seq, iif(code IS NULL, 'skill', 'code'), COALESCE(skill_name, substr(code, 1, ?4)) FROM programs
       WHERE episode_id IN (SELECT value FROM json_each(?1))
       ORDER BY episode_id, seq`,
    )
    // One more, to tell that it was cut.
    .bind(JSON.stringify(found), JSON.stringify(others), TEXT_CHARS + 1, CODE_CHARS + 1)
    .all<Item & { episode_id: string }>();
  for (const { episode_id, ...item } of results) {
    if (!items.has(episode_id)) items.set(episode_id, []);
    items.get(episode_id)!.push(item);
  }
  return items;
}

// `found` is in the order of how well they fit, so the last ones go when the text
// is too long.
function tell(found: Found[], others: Found[], items: Map<string, Item[]>, weights: Map<number, number>): string {
  let left = TOTAL_CHARS;
  // Only the program that fits best goes in, to run it again.
  let withCode = true;
  const parts: { startedAt: number; text: string }[] = [];
  for (const episode of found) {
    const lines = around(episode, items.get(episode.id) ?? [], weights).map((item) => {
      if (item === null) return "…";
      if (item.kind === "person") return `相手: ${short(item.text, TEXT_CHARS)}`;
      if (item.kind === "nui") return `ぬい: ${short(item.text, TEXT_CHARS)}`;
      if (item.kind === "skill") return `（わざ「${item.text}」を動かした）`;
      if (!withCode) return "（プログラムを動かした）";
      withCode = false;
      return `プログラム:\n${short(item.text, CODE_CHARS)}`;
    });
    const text = `[${dateOf(episode.startedAt)}]\n${lines.join("\n")}`;
    if (parts.length > 0 && text.length > left) break;
    left -= text.length;
    parts.push({ startedAt: episode.startedAt, text });
  }
  const more: { startedAt: number; text: string }[] = [];
  for (const { id, startedAt } of others) {
    const said = (items.get(id) ?? []).filter((item) => item.kind === "person").map((item) => item.text);
    if (said.length === 0) continue;
    const text = `- ${dateOf(startedAt)} ${short(said.join(" / "), TEXT_CHARS)}`;
    if (text.length > left) break;
    left -= text.length;
    more.push({ startedAt, text });
  }
  if (parts.length + more.length === 0) return NOTHING_FOUND;
  const sorted = (list: typeof parts) => list.sort((a, b) => a.startedAt - b.startedAt).map(({ text }) => text);
  return [
    ...(parts.length > 0 ? ["見つけた記憶（古い順）:", ...sorted(parts)] : ["その言葉の記憶は見つかりませんでした。"]),
    ...(more.length > 0 ? ["その時期のほかの会話で相手が言ったこと（古い順）:", ...sorted(more)] : []),
  ].join("\n");
}

// What was said around the words, first where the most of them are, with null
// where something is left out.
function around({ words }: Found, items: Item[], weights: Map<number, number>): (Item | null)[] {
  const scores = new Map<number, number>();
  for (const [word, seqs] of words) for (const seq of seqs) scores.set(seq, (scores.get(seq) ?? 0) + weights.get(word)!);
  const kept = new Set<Item>();
  for (const [seq] of [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
    const near = items.filter((item) => Math.abs(item.seq - seq) <= AROUND && !kept.has(item));
    if (kept.size > 0 && kept.size + near.length > EPISODE_LINES) break;
    for (const item of near) kept.add(item);
  }
  const shown: (Item | null)[] = [];
  for (const item of items) {
    if (kept.has(item)) shown.push(item);
    else if (shown.length === 0 || shown.at(-1) !== null) shown.push(null);
  }
  return shown;
}

function short(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, chars)}…` : text;
}

// A day in Japan with its weekday, such as 2026-12-27（日）.
export function dayOf(at: number): string {
  const date = new Date(at + JST_MS);
  return `${date.toISOString().slice(0, 10)}（${"日月火水木金土"[date.getUTCDay()]}）`;
}

function dateOf(at: number): string {
  return `${dayOf(at)}${new Date(at + JST_MS).toISOString().slice(11, 16)}`;
}
