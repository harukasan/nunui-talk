import { mkdirSync, writeFileSync } from "node:fs";
import type { Reporter, TestModule } from "vitest/node";
import type { WikiEval } from "./result";

// Writes the pages to a Markdown file, and prints how it went.
export default class WikiReporter implements Reporter {
  constructor(private readonly settings: Record<string, string> = {}) {}

  onTestRunEnd(modules: readonly TestModule[]): void {
    for (const module of modules) {
      for (const error of module.errors()) console.log(`! ${String(error.message)}`);
      for (const test of module.children.allTests()) {
        for (const error of test.result().errors ?? []) console.log(`! ${test.name}: ${error.message}`);
        const { result } = test.meta() as { result?: WikiEval };
        if (result) this.write(result);
      }
    }
  }

  private write({ pages, lines, wrong, onlyInDiary, turns, ms, usd, checkUsd }: WikiEval): void {
    const settings = Object.entries(this.settings).map(([name, value]) => `${name}=${value}`).join(" ");
    const summary = [
      ...(settings ? [settings, ""] : []),
      `${pages.length}ページ、${lines}行。${turns}ターン、${Math.round(ms / 1000)}秒、${usd.toFixed(2)}ドル（確かめるのに、ほかに${checkUsd.toFixed(2)}ドル）`,
      "",
      `記録にないとされた行: ${wrong.length}行`,
      ...wrong.map(({ page, line, why }) => `- ${page}: ${line} → ${why}`),
      "",
      `「にっき」だけに書かれた会話: ${onlyInDiary.length}件`,
      ...onlyInDiary.map((text) => `- ${text}`),
    ].join("\n");
    const texts = pages.map(({ kind, title, summary, names, body }) => `# ${title}（${kind}）\n\n${summary}${names ? `\n\n別の呼び名: ${names}` : ""}\n\n${body}`);
    mkdirSync("evals/results", { recursive: true });
    const file = `evals/results/wiki-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
    writeFileSync(file, `${summary}\n\n---\n\n${texts.join("\n\n---\n\n")}\n`);
    console.log(`\n${summary}\n\n${file}`);
  }
}
