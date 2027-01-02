import { safeMarkdown } from "./markdown";

// The text of a page of the Wiki as HTML: its sources become buttons, which open
// the talk or the notes, and its links open the page. src/views/wiki.html puts it
// in as it is.

const md = safeMarkdown();

// [[題名]], [会話12] and [わざづくり3].
const MARKS = /\[\[([^[\]\n]+)\]\]|\[(会話|わざづくり)(\d+)\]/g;

const { escapeHtml } = md.utils;
const pageLink = (title: string) => `<a href="#${escapeHtml(encodeURIComponent(title))}">${escapeHtml(title)}</a>`;
const source = (of: string, number: string) =>
  `<button type="button" class="source" data-of="${of === "会話" ? "talk" : "notes"}" data-number="${number}" aria-label="${of}${number}を開く">${number}</button>`;

md.renderer.rules.text = (tokens, i) => {
  const text = tokens[i].content;
  let html = "";
  let from = 0;
  for (const mark of text.matchAll(MARKS)) {
    const [whole, title, of, number] = mark;
    html += escapeHtml(text.slice(from, mark.index)) + (title === undefined ? source(of, number) : pageLink(title.trim()));
    from = mark.index + whole.length;
  }
  return html + escapeHtml(text.slice(from));
};

export function wikiHtml(body: string): string {
  return md.render(body);
}

// The lines that came and went from one version to the next.
export function changedLines(before: string, after: string): { added: string[]; removed: string[] } {
  const lines = (body: string) => body.split("\n").filter((line) => line.trim() !== "");
  const [old, now] = [lines(before), lines(after)];
  return { added: now.filter((line) => !old.includes(line)), removed: old.filter((line) => !now.includes(line)) };
}
