import MarkdownIt from "markdown-it";

// Makes HTML of Markdown that an LLM wrote (the notes and the reviews of a
// skill, the posts of nunui-verse) for the pages of the dashboard, which put it
// in as it is. The LLM read pages of the web, so nothing in it may run or load:
// HTML in it is shown as text, only https links are made, and images are not.
export function safeMarkdown() {
  const md = new MarkdownIt({ html: false, breaks: true }).disable("image");
  md.validateLink = (url) => /^https:\/\//i.test(url.trim());
  md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
    tokens[i].attrSet("target", "_blank");
    tokens[i].attrSet("rel", "noopener noreferrer");
    return self.renderToken(tokens, i, options);
  };
  return md;
}

const md = safeMarkdown();

export function markdownHtml(text: string): string {
  return md.render(text);
}

// The reasons of a review as a list, each of them Markdown; "" without any.
export function reasonsHtml(review: unknown): string {
  const reasons = (review as { reasons?: unknown } | null)?.reasons;
  if (!Array.isArray(reasons) || reasons.length === 0) return "";
  return `<ul>${reasons.map((reason) => `<li>${markdownHtml(String(reason))}</li>`).join("")}</ul>`;
}
