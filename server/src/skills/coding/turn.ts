import type { CallOutput, ToolCall } from "./agent";
import { type NeedsPart, REQUESTING_TOOLS, runTool, type Submitted, type ToolContext } from "./tools";

// What a turn came to: the work goes on, a skill was submitted for the
// review, or a part that the nui does not have is missing. Whether the job
// ends with it is for the job to decide: after a review that asks for fixes,
// the work goes on from a submitted skill.
export type TurnOutcome = { kind: "continue" } | Submitted | NeedsPart;

// Told to the LLM for each call after the one that handed something in.
const SKIPPED: Record<Exclude<TurnOutcome["kind"], "continue">, string> = {
  submitted: "わざを出したので、このツールは実行しませんでした。",
  needs_part: "足りない部品を伝えたので、このツールは実行しませんでした。",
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

const encoder = new TextEncoder();
const bytesOf = (output: string) => encoder.encode(JSON.stringify(output)).length;

// The tools that a turn calls, and how often the job ran each of the tools
// that it may only run so often, in the turns before.
export type TurnTools = Omit<ToolContext, "simulations" | "fetches">;
export interface ToolCounts {
  simulations: number;
  fetches: number;
}

// The calls of the tools in one turn (one response of the LLM), as Workspace
// keeps the changes of the files: runs the calls in order until one hands in
// a skill or a missing part, answers the rest without running them, and
// counts only the calls that ran the tool (not those refused before it ran).
// goingOn tells whether the job may go on: it is asked before the first call,
// as the job may have ended while the LLM answered, and before each
// call that sends a request out. Once it says no, no call runs.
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
  ) {}

  async run(calls: readonly ToolCall[]): Promise<void> {
    for (const [i, call] of calls.entries()) {
      if (this.outcome.kind !== "continue") {
        this.answer(call, SKIPPED[this.outcome.kind]);
        continue;
      }
      if (!this.stopped && (i === 0 || REQUESTING_TOOLS.has(call.name)) && !(await this.goingOn())) this.stopped = true;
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
      });
      if (result.ran) this.ran[result.ran] += 1;
      // An output bigger than the room is not kept, though the tool ran.
      this.answer(call, this.outputBytes + bytesOf(result.output) > MAX_TURN_OUTPUTS ? NO_ROOM : result.output);
      if (result.handedIn) this.outcome = result.handedIn;
    }
  }

  private answer(call: ToolCall, output: string): void {
    this.outputs.push({ id: call.id, output });
    this.outputBytes += bytesOf(output);
  }
}
