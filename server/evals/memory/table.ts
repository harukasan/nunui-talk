import { REMEMBERED, STAGES, type Stage } from "./cases";
import type { Result } from "./run";
import { MEMORY_TOOL } from "./score";

const share = (part: Result[], whole: Result[]) =>
  whole.length === 0 ? "" : `${part.length}/${whole.length}（${Math.round((part.length / whole.length) * 100)}%）`;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : sorted[sorted.length >> 1];
}

// The results as a table in Markdown, to paste into a pull request.
export function table(results: Result[]): string {
  const rows = (Object.keys(STAGES) as Stage[]).map((stage) => {
    const of = (memory: boolean) => results.filter((r) => r.stage === stage && r.memory === memory);
    const remembered = REMEMBERED.includes(stage);
    // The other stages do not use episodes.ts, and are asked once.
    const [asked, without] = remembered ? [of(true), of(false)] : [of(false), []];
    const cells = [share(asked.filter((r) => r.ok), asked), share(without.filter((r) => r.ok), without)];
    return `| ${STAGES[stage]} | ${cells.join(" | ")} |`;
  });
  const needed = results.filter((r) => r.memory);
  rows.unshift(`| 要るときに思い出そうとする | ${share(needed.filter((r) => r.tools.includes(MEMORY_TOOL)), needed)} |  |`);
  const usd = results.reduce((sum, r) => sum + r.usd, 0);
  return [
    "| 調べること | 記憶あり | 記憶なし |",
    "| --- | --- | --- |",
    ...rows,
    "",
    `返事までの時間の中央値は${(median(results.map((r) => r.ms)) / 1000).toFixed(1)}秒、費用は合計${usd.toFixed(2)}ドルでした。`,
  ].join("\n");
}
