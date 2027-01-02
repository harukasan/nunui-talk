// A page of the Wiki: its kinds, where it is, and the rules of its text. The tables are in
// server/migrations/0019_wiki.sql.

// What a page is written from: the talks about a topic, what was looked up while
// making a skill, or the talks of one day. It says who may read and change a page,
// so it does not change when the page moves.
export type WikiKind = "topic" | "research" | "diary";

// The pages that are written from the talks.
export const TALK_KINDS: readonly WikiKind[] = ["topic", "diary"];

// The day that a title says, which makes the page a diary.
export const isDay = (title: string) => /^\d{4}-\d{2}-\d{2}$/.test(title);

// The top directories besides the diary: people and pets, with all about them, and
// what is not about anybody. The latter is under its field from the start, such as
// しらべたこと/作品, as it would be a heap. Whether a page is from the talks or looked
// up is told by its kind, not by its place.
const THINGS = "しらべたこと";
const TOP_DIRECTORIES: Record<Exclude<WikiKind, "diary">, readonly string[]> = {
  topic: ["ひと", THINGS],
  research: [THINGS],
};
export const topOf = (directory: string) => directory.split("/")[0];

// What is wrong with a place for a page, or null. `others` are the top directories
// that are there besides the first ones: a pass adds none.
export function wrongPlace(directory: string, kind: Exclude<WikiKind, "diary">, others: Iterable<string>): string | null {
  if (!isDirectory(directory)) {
    return `「${directory}」は使えません。ディレクトリは「しらべたこと/作品」のように、${MAX_DIRECTORY_NAME}文字までの名前を「/」でつなぎ、${MAX_DEPTH}段までにします。`;
  }
  const tops = new Set([...TOP_DIRECTORIES[kind], ...others]);
  if (!tops.has(topOf(directory))) return `「${directory}」は使えません。いちばん上は、${[...tops].join("、")}のどれかにします。`;
  if (directory === THINGS) return `「${THINGS}」は、「${THINGS}/作品」のように、中のディレクトリに分けて置きます。`;
  return null;
}

// Where the diary of a day is. The directories of the diaries are not the LLM's to
// choose, which would split the days in another way each time.
export const diaryDirectory = (day: string) => `にっき/${day.slice(0, 4)}`;

// The most characters of a page, so that one is read at a glance, and of what the
// list says of it.
export const MAX_BODY = 6000;
export const MAX_TITLE = 40;
export const MAX_SUMMARY = 80;
export const MAX_NAMES = 12;
// How deep the directories go, and the most characters of the name of one.
export const MAX_DEPTH = 3;
export const MAX_DIRECTORY_NAME = 20;

// A page in the list.
export interface WikiPageInfo {
  kind: WikiKind;
  // Such as しらべたこと/作品.
  directory: string;
  title: string;
  summary: string;
  names: string[];
}

export interface WikiPage extends WikiPageInfo {
  body: string;
}

// Whether a directory is the other or somewhere in it.
export const isIn = (directory: string, other: string) => directory === other || directory.startsWith(`${other}/`);

export function isDirectory(text: string): boolean {
  const names = text.split("/");
  return names.length <= MAX_DEPTH && names.every((name) => name !== "" && name === name.trim() && name.length <= MAX_DIRECTORY_NAME && !/[\n[\]]/.test(name));
}

// What a page says that it is from: [会話12], [わざづくり3] and the addresses of
// web pages.
const SOURCE = /\[(会話|わざづくり)(\d+)\]|https?:\/\/[^\s()[\]<>（）「」、。]+/g;
const LINK = /\[\[([^[\]\n]+)\]\]/g;

export const episodeSource = (number: number) => `[会話${number}]`;
export const codingJobSource = (number: number) => `[わざづくり${number}]`;

// The sources in a text, as they are written there.
export function sourcesIn(text: string): Set<string> {
  return new Set(text.match(SOURCE) ?? []);
}

// The numbers of the episodes, or of the coding jobs, among the sources of a text.
export function numbersIn(text: string, of: "会話" | "わざづくり"): number[] {
  return [...new Set([...text.matchAll(SOURCE)].filter(([, kind]) => kind === of).map(([, , number]) => Number(number)))];
}

// The titles that a text links to.
export function linksIn(text: string): Set<string> {
  return new Set([...text.matchAll(LINK)].map(([, title]) => title.trim()));
}

// The lines that say something without a source. A heading needs none.
export function linesWithoutSource(body: string): string[] {
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^#{1,6} /.test(line) && sourcesIn(line).size === 0);
}

// The text without the blank lines that edits leave inside a list.
export const tidied = (body: string) => body.replace(/^(\s*- .*)\n{2,}(?=\s*- )/gm, "$1\n").trim();
