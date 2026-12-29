import type { CallOutput, ToolCall } from "./agent";
import {
  GITHUB_STOPPED,
  type AskedQuestion,
  type NeedsPart,
  REQUESTING_TOOLS,
  runTool,
  SCENARIOS_STOPPED,
  SIMULATION_STOPPED,
  type Submitted,
  type ToolContext,
  type ToolResult,
} from "./tools";

// What a turn came to: the work goes on, a skill was submitted for the
// review, a part that the nui does not have is missing, or a question waits
// for its answer. Whether the job
// ends with it is for the job to decide: after a review that asks for fixes,
// the work goes on from a submitted skill.
export type TurnOutcome = { kind: "continue" } | Submitted | NeedsPart | AskedQuestion;

// Told to the LLM for each call after the one that handed something in.
const SKIPPED: Record<Exclude<TurnOutcome["kind"], "continue">, string> = {
  submitted: "わざを出したので、このツールは実行しませんでした。",
  needs_part: "足りない部品を伝えたので、このツールは実行しませんでした。",
  question: "質問の答えを待つので、このツールは実行しませんでした。要るなら、もう一度呼んでください。",
};

// Told to the LLM for each call that was not run because the job ended
// (stopped, or taken as stuck).
const STOPPED = "コーディングジョブが終わったので、このツールは実行しませんでした。";

// The outputs of a turn are kept in one row of skill_coding_job_turns, and D1 keeps
// up to 2,000,000 bytes in a row: the outputs of a turn stay within
// MAX_TURN_OUTPUTS bytes (UTF-8, as JSON). Once less than ROOM_FOR_A_CALL is
// left, which is more than the biggest output of a tool (a page of MAX_PAGE
// characters), no more calls run in the turn.
export const MAX_TURN_OUTPUTS = 1_200_000;
const ROOM_FOR_A_CALL = 400_000;
// Told to the LLM for a call that the turn had no room for.
const NO_ROOM = "このターンのツールの結果が大きくなったので、このツールは実行しませんでした。次のターンで呼んでください。";

// The outputs of the calls that did not run, or that the end of the job cut.
const NOT_RUN: ReadonlySet<string> = new Set([...Object.values(SKIPPED), STOPPED, NO_ROOM, SIMULATION_STOPPED, SCENARIOS_STOPPED, GITHUB_STOPPED]);

// Whether a call did not do its work, by its output, for the dashboard.
export function wasNotRun(output: string): boolean {
  return NOT_RUN.has(output);
}

const encoder = new TextEncoder();
const bytesOf = (output: string) => encoder.encode(JSON.stringify(output)).length;

// The tools that a turn calls, and how often the job ran each of the tools
// that it may only run so often, in the turns before.
export type TurnTools = Omit<ToolContext, "simulations" | "fetches" | "goingOn">;
export interface ToolCounts {
  simulations: number;
  fetches: number;
}

// What the calls of a turn that sent requests out returned, kept as soon as
// each ran, so that a turn that runs again after it failed to be kept does
// not send them again.
export interface KeptCalls {
  get(callId: string): ToolResult | undefined;
  keep(callId: string, result: ToolResult): Promise<void>;
}

const NOTHING_KEPT: KeptCalls = { get: () => undefined, keep: async () => {} };

// The calls of the tools in one turn (one response of the LLM), as Workspace
// keeps the changes of the files: runs the calls in order until one hands in
// a skill, a missing part or a question, answers the rest without running them, and
// counts only the calls that ran the tool (not those refused before it ran).
// goingOn tells whether the job may go on: it is asked before the first call,
// as the job may have ended while the LLM answered, and before each
// call that sends a request out; a call that sends several asks it before
// each of them. Once it says no, no call runs. A call that sends requests out
// and ran before, in a run of the turn that failed to be kept, gives what it
// returned then (kept), and does not run again. onCall hears of each call that
// sends requests out, which may take a while, before goingOn is asked for it.
export class SkillCodingTurn {
  readonly outputs: CallOutput[] = [];
  outcome: TurnOutcome = { kind: "continue" };
  // How often this turn ran each tool that is counted.
  readonly ran: ToolCounts = { simulations: 0, fetches: 0 };
  // The job ended (was stopped, or taken as stuck) during the turn.
  stopped = false;
  // The bytes of the outputs, as they are kept.
  private outputBytes = 0;

  constructor(
    private readonly tools: TurnTools,
    private readonly before: ToolCounts,
    private readonly goingOn: () => Promise<boolean> = async () => true,
    private readonly kept: KeptCalls = NOTHING_KEPT,
    private readonly onCall: (call: ToolCall) => Promise<void> = async () => {},
  ) {}

  async run(calls: readonly ToolCall[]): Promise<void> {
    // Asked before any call, kept or not: the job may have ended while the
    // LLM answered, or before the turn runs again.
    if (calls.length > 0 && !(await this.goingOn())) this.stopped = true;
    for (const call of calls) {
      if (this.outcome.kind !== "continue") {
        this.answer(call, SKIPPED[this.outcome.kind]);
        continue;
      }
      const ran = this.kept.get(call.id);
      if (ran) {
        this.took(call, ran);
        continue;
      }
      if (!this.stopped && REQUESTING_TOOLS.has(call.name)) {
        await this.onCall(call);
        if (!(await this.goingOn())) this.stopped = true;
      }
      if (this.stopped) {
        this.answer(call, STOPPED);
        continue;
      }
      if (this.outputBytes > MAX_TURN_OUTPUTS - ROOM_FOR_A_CALL) {
        this.answer(call, NO_ROOM);
        continue;
      }
      const result = await runTool(call.name, call.arguments, {
        ...this.tools,
        simulations: this.before.simulations + this.ran.simulations,
        fetches: this.before.fetches + this.ran.fetches,
        goingOn: this.goingOn,
      });
      if (REQUESTING_TOOLS.has(call.name)) await this.kept.keep(call.id, result);
      this.took(call, result);
    }
  }

  // Takes what a call returned.
  private took(call: ToolCall, result: ToolResult): void {
    if (result.ran) this.ran[result.ran] += 1;
    if (result.ended) this.stopped = true;
    // An output bigger than the room is not kept, though the tool ran.
    this.answer(call, this.outputBytes + bytesOf(result.output) > MAX_TURN_OUTPUTS ? NO_ROOM : result.output);
    if (result.handedIn) this.outcome = result.handedIn;
  }

  private answer(call: ToolCall, output: string): void {
    this.outputs.push({ id: call.id, output });
    this.outputBytes += bytesOf(output);
  }
}
