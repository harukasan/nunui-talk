// What a run of wiki.eval.ts gives reporter.ts.
export interface WikiEval {
  pages: { directory: string; title: string; summary: string; names: string | null; body: string }[];
  // How many lines the pages have, and the ones that the records do not say.
  lines: number;
  wrong: { page: string; line: string; why: string }[];
  // What was said in the talks that only the schedule names.
  onlyInSchedule: string[];
  turns: number;
  ms: number;
  usd: number;
  // What the check of the lines cost.
  checkUsd: number;
}
