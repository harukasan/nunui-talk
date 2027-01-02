// A page of the Wiki: its kinds, and the rules of its text. The tables are in
// server/migrations/0019_wiki.sql.

// The kinds, and how the LLM and the dashboard call them.
export const WIKI_KINDS = {
  person: "ひと",
  place: "ばしょ",
  topic: "もの・こと",
  research: "しらべたこと",
  diary: "にっき",
} as const;
export type WikiKind = keyof typeof WIKI_KINDS;

// The pages that are written from the talks.
export const TALK_KINDS: readonly WikiKind[] = ["person", "place", "topic", "diary"];

// The most characters of a page, so that one is read at a glance, and of what the
// list says of it.
export const MAX_BODY = 6000;
export const MAX_TITLE = 40;
export const MAX_SUMMARY = 80;
export const MAX_NAMES = 12;

// A page in the list.
export interface WikiPageInfo {
  kind: WikiKind;
  title: string;
  summary: string;
  names: string[];
}

export interface WikiPage extends WikiPageInfo {
  body: string;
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
