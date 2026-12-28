import { REMEMBERED, STAGES, type Stage } from "./cases";
import type { Result } from "./run";
import { MEMORY_TOOL } from "./score";

const share = (part: Result[], whole: Result[]) =>
  whole.length === 0 ? "" : `${part.length}/${whole.length}（${Math.round((part.length / whole.length) * 100)}%）`;

// The value that this share of the values are not above.
function quantile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}

const times = (ms: number[]) =>
  `中央値${(quantile(ms, 0.5) / 1000).toFixed(1)}秒、90%点${(quantile(ms, 0.9) / 1000).toFixed(1)}秒`;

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
  const input = results.reduce((sum, r) => sum + r.input, 0);
  const cached = results.reduce((sum, r) => sum + r.cachedInput, 0);
  return [
    "| 調べること | 記憶あり | 記憶なし |",
    "| --- | --- | --- |",
    ...rows,
    "",
    `話し始めまでの時間は、${times(results.map((r) => r.speechMs))}でした。`,
    `返事の終わりまでの時間は、${times(results.map((r) => r.ms))}でした。`,
    `入力のトークンのうち、${input === 0 ? 0 : Math.round((cached / input) * 100)}%がキャッシュから読まれました。`,
    `費用は合計${usd.toFixed(2)}ドルでした。`,
  ].join("\n");
}
