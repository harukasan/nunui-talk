import { describe, expect, it } from "vitest";
import { markdownHtml, reasonsHtml } from "../src/dashboard/markdown";

describe("Markdown on the dashboard", () => {
  it("makes the parts of a note HTML, and keeps its line ends", () => {
    const html = markdownHtml("## メモ\n\n1. `skill.rb`\n2. **おわる**\n\n一行目\n二行目");
    expect(html).toContain("<h2>メモ</h2>");
    expect(html).toContain("<li><code>skill.rb</code></li>");
    expect(html).toContain("<strong>おわる</strong>");
    expect(html).toMatch(/一行目<br>\s*二行目/);
  });

  it("shows HTML as text", () => {
    expect(markdownHtml('<img src=x onerror="alert(1)">')).not.toContain("<img");
    expect(markdownHtml("a <b onclick=x>b</b>")).toContain("&lt;b onclick=x&gt;");
  });

  it("loads no image, and links only to https, in a new tab", () => {
    expect(markdownHtml("![a](https://example.com/a.png)")).not.toContain("<img");
    expect(markdownHtml("[a](javascript:alert(1))")).not.toContain("<a");
    expect(markdownHtml("[a](data:text/html,x)")).not.toContain("<a");
    expect(markdownHtml("[a](http://example.com/)")).not.toContain("<a");
    expect(markdownHtml("[a](/dashboard/admin)")).not.toContain("<a");
    const link = markdownHtml("[a](https://example.com/)");
    expect(link).toContain('href="https://example.com/"');
    expect(link).toContain('target="_blank" rel="noopener noreferrer"');
  });

  it("lists the reasons of a review, each on its own", () => {
    expect(reasonsHtml({ verdict: "fix", reasons: ["**a**", "- b"] })).toMatch(/^<ul><li><p><strong>a<\/strong><\/p>\s*<\/li><li><ul>/);
    expect(reasonsHtml({ why: "no verdict" })).toBe("");
    expect(reasonsHtml(null)).toBe("");
  });
});
