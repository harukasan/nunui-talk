import type { TurnOutcome } from "./values";


// What a turn keeps as the output of a call that did not run, or that the end
// of the job cut: the LLM reads it, and the dashboard tells such a call by it.

// For each call after the one that handed something in.
export const SKIPPED: Record<Exclude<TurnOutcome["kind"], "continue">, string> = {
  submitted: "わざを出したので、このツールは実行しませんでした。",
  needs_part: "足りない部品を伝えたので、このツールは実行しませんでした。",
  question: "質問の答えを待つので、このツールは実行しませんでした。要るなら、もう一度呼んでください。",
};

// For each call that was not run because the job ended (stopped, or taken as
// stuck).
export const STOPPED = "コーディングジョブが終わったので、このツールは実行しませんでした。";
// The same, for a call that had begun when the job ended.
export const GITHUB_STOPPED = "コーディングジョブが終わったので、GitHubに聞くのをやめました。";
export const SIMULATION_STOPPED = "コーディングジョブが終わったので、シミュレーターは動かしませんでした。";
export const SCENARIOS_STOPPED = "コーディングジョブが終わったので、残りのシナリオは動かしませんでした。";

// For a call that the turn had no room for.
export const NO_ROOM = "このターンのツールの結果が大きくなったので、このツールは実行しませんでした。次のターンで呼んでください。";

const NOT_RUN: ReadonlySet<string> = new Set([...Object.values(SKIPPED), STOPPED, NO_ROOM, SIMULATION_STOPPED, SCENARIOS_STOPPED, GITHUB_STOPPED]);

// Whether a call did not do its work, by its output.
export function wasNotRun(output: string): boolean {
  return NOT_RUN.has(output);
}
