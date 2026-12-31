import { z } from "zod";
import { toHiragana } from "../../aquestalk/normalize";
import type { Feeling, Mood } from "../conversation/feelings";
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
// The most characters of one text, of the program and of the whole, so that the
// reply stays fast.
const TEXT_CHARS = 200;
const CODE_CHARS = 3000;
const TOTAL_CHARS = 8000;
// How much of a long text is shown before the word that was found.
const BEFORE_CHARS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_MS = 9 * 60 * 60 * 1000;

// How bright an utterance has to be, from 1 to 5, to be told as the brightest of
// the time, and how dark as the darkest. A question or a request is near 3.
const BRIGHT = 3.5;
const DARK = 2.5;

export const NOTHING_FOUND = "記憶は見つかりませんでした。";

// A thing that was said or run in an episode.
type Item = { seq: number; at: number; kind: "person" | "nui" | "code" | "skill"; text: string };
// An episode, with the places where each word is. `at` is the first time in it that
// is in the dates asked for.
type Found = { id: string; at: number; words: Map<number, number[]> };
// The times to look in, from `since` until before `until`. An episode may go on
// past midnight, so each thing in it counts by its own time.
type Times = { since: number; until: number };
// How the person seemed to feel when saying something. `place` is where it was
// said: the id of the episode and the seq.
type Felt = { place: string; at: number; text: string; feeling: Feeling; mood: Mood; brightness: number | null };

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
  const times: Times = {
    since: query.from === null ? 0 : startOf(query.from),
    until: query.to === null ? Number.MAX_SAFE_INTEGER : startOf(query.to) + DAY_MS,
  };

  const [stored, recent, storedFeelings] = await Promise.allSettled([
    findStored(sources.db, nuiId, words, times, dated),
    sources.notMoved().then((events) => findRecent(events, words, times)),
    dated ? readFeelings(sources.db, nuiId, times) : [],
  ]);
  // The rest is told without them.
  if (storedFeelings.status === "rejected") console.warn({ memoryFeelings: String(storedFeelings.reason) });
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
    ? [...all.values()].filter((e) => !shown.has(e.id)).sort((a, b) => b.at - a.at).slice(0, MAX_OTHERS)
    : [];
  if (found.length + others.length === 0) return NOTHING_FOUND;

  const missing = (episodes: Found[]) => episodes.map((e) => e.id).filter((id) => !items.has(id));
  for (const [id, stored] of await readItems(sources.db, missing(found), missing(others))) items.set(id, stored);
  // Of the others only what the person said then.
  const { since, until } = times;
  const said = others.map(({ id, at }) => ({
    at,
    texts: (items.get(id) ?? []).filter((item) => item.kind === "person" && item.at >= since && item.at < until).map((item) => item.text),
  }));
  // What is just being moved may be in both.
  const felt = new Map<string, Felt>();
  if (dated) {
    if (storedFeelings.status === "fulfilled") for (const one of storedFeelings.value) felt.set(one.place, one);
    if (recent.status === "fulfilled") for (const one of recent.value.felt) felt.set(one.place, one);
  }
  const feelings = feelingsOf([...felt.values()]);
  return [tell(found, said, items, words, weights), ...(feelings ? [feelings] : [])].join("\n");
}

// Midnight in Japan.
function startOf(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) - JST_MS;
}

async function findStored(
  db: D1Database,
  nuiId: string | null,
  words: string[][],
  { since, until }: Times,
  dated: boolean,
): Promise<{ episodes: Found[] }> {
  const texts = words.flatMap((spelled, word) => spelled.map((text) => ({ word, text })));
  const hits = db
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
  const inDates = db
    .prepare(
      `SELECT u.episode_id AS id, MIN(u.at) AS at, NULL AS word, NULL AS seqs
       FROM episodes AS e JOIN utterances AS u ON u.episode_id = e.id
       WHERE e.nui_id IS ?1 AND e.started_at < ?3 AND u.at >= ?2 AND u.at < ?3 AND u.speaker = 'person'
       GROUP BY u.episode_id ORDER BY 2 DESC LIMIT ?4`,
    )
    .bind(nuiId, since, until, MAX_OTHERS + MAX_FOUND);
  const results = await db.batch<{ id: string; at: number; word: number | null; seqs: string | null }>([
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

async function readFeelings(db: D1Database, nuiId: string | null, { since, until }: Times): Promise<Felt[]> {
  const { results } = await db
    .prepare(
      `SELECT u.episode_id || ' ' || u.seq AS place, u.at, substr(u.text, 1, ?4) AS text, f.feeling, f.mood, f.brightness
       FROM episodes AS e JOIN utterances AS u ON u.episode_id = e.id
       JOIN utterance_feelings AS f ON f.episode_id = u.episode_id AND f.seq = u.seq
       WHERE e.nui_id IS ?1 AND e.started_at < ?3 AND u.at >= ?2 AND u.at < ?3`,
    )
    .bind(nuiId, since, until, TEXT_CHARS + 1)
    .all<Felt>();
  return results;
}

// The same among the events that are not in D1 yet, with what is in them.
function findRecent(
  events: EpisodeEvent[],
  words: string[][],
  { since, until }: Times,
): { episodes: Found[]; items: Map<string, Item[]>; felt: Felt[] } {
  const { over, open } = cut(events, null);
  const episodes: Found[] = [];
  const items = new Map<string, Item[]>();
  const felt: Felt[] = [];
  for (const part of [...over, open]) {
    const kept = remember(part);
    const all = kept.map((item, i): Item => {
      const place = { seq: i + 1, at: item.at };
      if ("speaker" in item) return { ...place, kind: item.speaker, text: item.text };
      return { ...place, kind: item.code === null ? "skill" : "code", text: item.code ?? item.skill_name! };
    });
    const then = all.filter((item) => item.at >= since && item.at < until);
    if (then.length === 0) continue;
    const id = part[0].episodeId ?? `event ${part[0].id}`;
    for (const [i, item] of kept.entries()) {
      if (!("speaker" in item) || !item.feelings || item.at < since || item.at >= until) continue;
      const { feeling, mood, feelingsReading } = item.feelings;
      felt.push({ place: `${id} ${i + 1}`, at: item.at, text: item.text, feeling, mood, brightness: feelingsReading?.brightness ?? null });
    }
    const found: Found = { id, at: Math.min(...then.map((item) => item.at)), words: new Map() };
    for (const [word, texts] of words.entries()) {
      const seqs = then.filter((item) => texts.some((text) => flat(item.text).includes(text))).map((item) => item.seq);
      if (seqs.length > 0) found.words.set(word, seqs);
    }
    episodes.push(found);
    items.set(id, all);
  }
  return { episodes, items, felt };
}

// The episodes with the most of the words first, and the newer of the same. A
// word that is in few of them weighs more (去年 and ハムスター).
function rank(episodes: Found[]): { found: Found[]; weights: Map<number, number> } {
  const counts = new Map<number, number>();
  for (const { words } of episodes) for (const word of words.keys()) counts.set(word, (counts.get(word) ?? 0) + 1);
  const weights = new Map([...counts].map(([word, count]) => [word, Math.log(1 + episodes.length / count)]));
  const score = (e: Found) => [...e.words.keys()].reduce((sum, word) => sum + weights.get(word)!, 0);
  const scored = episodes.map((episode) => ({ episode, score: score(episode) }));
  scored.sort((a, b) => b.score - a.score || b.episode.at - a.episode.at);
  return { found: scored.slice(0, MAX_FOUND).map(({ episode }) => episode), weights };
}

// What is in the episodes. Of the others only what the person said, cut to what is
// shown.
async function readItems(db: D1Database, found: string[], others: string[]): Promise<Map<string, Item[]>> {
  const items = new Map<string, Item[]>();
  if (found.length + others.length === 0) return items;
  const { results } = await db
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
function tell(
  found: Found[],
  others: { at: number; texts: string[] }[],
  items: Map<string, Item[]>,
  words: string[][],
  weights: Map<number, number>,
): string {
  // The words, the ones that weigh most first.
  const texts = [...weights].sort((a, b) => b[1] - a[1]).flatMap(([word]) => words[word]);
  let left = TOTAL_CHARS;
  // Only the program that fits best goes in, to run it again.
  let program: Item | undefined;
  const parts: { at: number; text: string }[] = [];
  for (const episode of found) {
    const all = items.get(episode.id) ?? [];
    const places = bestPlaces(episode, weights);
    const ran = program ? undefined : places.map((seq) => programOf(all, seq)).find((item) => item !== undefined);
    program ??= ran;
    const lines: string[] = [];
    let day = "";
    let skipped = false;
    for (const item of around(places, all, ran)) {
      if (item === null) {
        skipped = true;
        continue;
      }
      if (dayOf(item.at) !== day) {
        day = dayOf(item.at);
        lines.push(`[${dateOf(item.at)}]`);
      }
      if (skipped) lines.push("…");
      skipped = false;
      if (item.kind === "person") lines.push(`相手: ${excerpt(item.text, texts)}`);
      else if (item.kind === "nui") lines.push(`ぬい: ${excerpt(item.text, texts)}`);
      else if (item.kind === "skill") lines.push(`（わざ「${item.text}」を動かした）`);
      else lines.push(item === ran ? `プログラム:\n${short(item.text, CODE_CHARS)}` : "（プログラムを動かした）");
    }
    if (skipped) lines.push("…");
    const text = lines.join("\n");
    if (parts.length > 0 && text.length > left) break;
    left -= text.length;
    parts.push({ at: episode.at, text });
  }
  const more: { at: number; text: string }[] = [];
  for (const { at, texts } of others) {
    if (texts.length === 0) continue;
    const text = `- ${dateOf(at)} ${short(texts.join(" / "), TEXT_CHARS)}`;
    if (text.length > left) break;
    left -= text.length;
    more.push({ at, text });
  }
  if (parts.length + more.length === 0) return NOTHING_FOUND;
  const sorted = (list: typeof parts) => list.sort((a, b) => a.at - b.at).map(({ text }) => text);
  return [
    ...(parts.length > 0 ? ["見つけた記憶（古い順）:", ...sorted(parts)] : ["その言葉の記憶は見つかりませんでした。"]),
    ...(more.length > 0 ? ["その時期のほかの会話で相手が言ったこと（古い順）:", ...sorted(more)] : []),
  ].join("\n");
}

// How the time was, for when the person asks the nui how it was. Early and late
// count the same. Null when no feelings were read then.
function feelingsOf(felt: Felt[]): string | null {
  if (felt.length === 0) return null;
  const counts = (values: string[]) => {
    const each = new Map<string, number>();
    for (const value of values) each.set(value, (each.get(value) ?? 0) + 1);
    return [...each].sort((a, b) => b[1] - a[1]).map(([value, count]) => `${value}${count}回`).join("、");
  };
  const told = felt.filter((one): one is Felt & { brightness: number } => one.brightness !== null);
  // The newer of the same.
  told.sort((a, b) => b.brightness - a.brightness || b.at - a.at);
  const [brightest, darkest] = [told.at(0), told.findLast((one) => one.brightness === told.at(-1)!.brightness)];
  const line = (name: string, { at, text }: Felt) => `${name}: ${dateOf(at)} ${short(text, TEXT_CHARS)}`;
  return [
    "その時期の気持ち（発話から読みとったもの。だれの発話かはわからない）:",
    `相手の気持ち: ${counts(felt.map(({ feeling }) => feeling))}`,
    `ぬいの気分: ${counts(felt.map(({ mood }) => mood))}`,
    ...(brightest && brightest.brightness >= BRIGHT ? [line("いちばん明るかった発話", brightest)] : []),
    ...(darkest && darkest.brightness <= DARK ? [line("いちばん暗かった発話", darkest)] : []),
  ].join("\n");
}

// The places in an episode where the words are, the most of them first.
function bestPlaces({ words }: Found, weights: Map<number, number>): number[] {
  const scores = new Map<number, number>();
  for (const [word, seqs] of words) for (const seq of seqs) scores.set(seq, (scores.get(seq) ?? 0) + weights.get(word)!);
  return [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([seq]) => seq);
}

// The program that belongs to what was said at a place: the one that the reply ran,
// or else the one that was running.
function programOf(items: Item[], seq: number): Item | undefined {
  const ran = (item: Item) => item.kind === "code" || item.kind === "skill";
  const place = items.findIndex((item) => item.seq === seq);
  if (place < 0) return undefined;
  if (ran(items[place])) return items[place];
  for (const item of items.slice(place + 1)) {
    if (ran(item)) return item;
    if (item.kind === "person") break;
  }
  return items.slice(0, place).findLast(ran);
}

// What was said around the places, and the program, with null where something is
// left out.
function around(places: number[], items: Item[], program: Item | undefined): (Item | null)[] {
  const kept = new Set<Item>(program ? [program] : []);
  for (const seq of places) {
    const near = items.filter((item) => Math.abs(item.seq - seq) <= AROUND && !kept.has(item));
    if (kept.size > 1 && kept.size + near.length > EPISODE_LINES) break;
    for (const item of near) kept.add(item);
  }
  const shown: (Item | null)[] = [];
  for (const item of items) {
    if (kept.has(item)) shown.push(item);
    else if (shown.length === 0 || shown.at(-1) !== null) shown.push(null);
  }
  return shown;
}

// The part of a long text where the first of the words that is in it is.
function excerpt(text: string, words: string[]): string {
  if (text.length <= TEXT_CHARS) return text;
  // Where each character of the flat text is in the text.
  const places = [...text.matchAll(/[^/]/g)].map((match) => match.index);
  const plain = flat(text);
  const found = words.map((word) => plain.indexOf(word)).find((index) => index >= 0) ?? 0;
  const start = Math.max(0, Math.min((places[found] ?? 0) - BEFORE_CHARS, text.length - TEXT_CHARS));
  return `${start > 0 ? "…" : ""}${short(text.slice(start), TEXT_CHARS)}`;
}

function short(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, chars)}…` : text;
}

// A day in Japan with its weekday, such as 2026-12-27（日）.
export function dayOf(at: number): string {
  const date = new Date(at + JST_MS);
  return `${date.toISOString().slice(0, 10)}（${"日月火水木金土"[date.getUTCDay()]}）`;
}

// The same with the time, such as 2026-12-27（日）13:05.
export function dateOf(at: number): string {
  return `${dayOf(at)}${new Date(at + JST_MS).toISOString().slice(11, 16)}`;
}
