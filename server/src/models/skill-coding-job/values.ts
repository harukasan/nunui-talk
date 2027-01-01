import { z } from "zod";
import type { SkillArg } from "../skills/args";
import type { FileEntry } from "./files";

// The values of a coding job: what the tables of the job keep, and what the
// steps that run it (jobs/skill-coding/) hand to it.

// The job.

// The states of a job that is not over: a nui has one at most.
export const OPEN_SKILL_CODING_JOB_STATES = ["queued", "waiting_owner", "running", "reviewing"] as const;
export type OpenSkillCodingJobState = (typeof OPEN_SKILL_CODING_JOB_STATES)[number];
// The job of a nui that is not over, as its replies may tell of it.
export interface OpenSkillCodingJob {
  // The name of the skill, in hiragana.
  name: string;
  state: OpenSkillCodingJobState;
  // Whether the nui had the skill already, whose version so far stays usable.
  remakes: boolean;
  // When its proposal was accepted.
  createdAt: number;
}
// The same states as a list in SQL, for IN (...).
export const OPEN_SKILL_CODING_JOB_SQL = OPEN_SKILL_CODING_JOB_STATES.map((s) => `'${s}'`).join(", ");
// A job that is not over after this long is taken as stuck, and no longer
// keeps its nui from making another skill: it ends (failed, with
// STUCK_SKILL_CODING_JOB_RESULT) when the nui accepts another proposal.
export const STUCK_SKILL_CODING_JOB_MS = 60 * 60_000;
export const STUCK_SKILL_CODING_JOB_RESULT = { kind: "stuck" } as const satisfies SkillCodingJobResult;

// What result keeps of a job: what a turn handed in (a submitted skill waits
// for the review), why it stopped, or the skill that the review passed.
export type SkillCodingJobResult =
  | Submitted
  | NeedsPart
  | { kind: "limit"; limit: keyof Limits }
  | { kind: "error"; error: string }
  // Not over an hour after it was made: ended when the nui accepted another
  // proposal (STUCK_SKILL_CODING_JOB_MS).
  | { kind: "stuck" }
  | { kind: "review"; verdict: "fix" | "reject"; reasons: string[] }
  // The reviewer answered with no verdict, as when it refused.
  | { kind: "no_verdict"; why: string }
  // The review passed a new skill, but the nui has a skill of its name.
  | { kind: "name_taken" }
  | { kind: "saved"; skillId: number; version: number; state: "trial" | "draft" };

// A job as it is kept.
export interface SkillCodingJobRecord {
  id: string;
  nuiId: string;
  // create makes a new skill; repair makes again the skill skillId.
  kind: "create" | "repair";
  name: string;
  request: string;
  state: string;
  skillId: number | null;
  turns: number;
  usd: number;
  createdAt: number;
  endedAt: number | null;
  result: SkillCodingJobResult | null;
  doing: Doing;
}

// When a job stops though it did not end in a turn (vars SKILL_CODING_JOB_MAX_*).
export interface Limits {
  turns: number;
  usd: number;
  minutes: number;
}

// What the coding agent is asked: the job, the name of the skill, and what
// the nui was asked to make.
export interface SkillCodingJobRequest {
  id: string;
  name: string;
  request: string;
  // Whether the nui has the skill and it is made again: the working folder
  // has its code from the start.
  remakes?: boolean;
  // The arguments that the skill takes as the nui has it.
  args?: SkillArg[];
}

// The turns.

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface CallOutput {
  id: string;
  output: string;
}

export interface ModelTurn {
  // The id of the response, which the next turn goes on from.
  id: string;
  calls: ToolCall[];
  // How often it searched the web.
  searches: number;
  usd: number;
}

// What the coding agent is at right now, for the dashboard: a call that it
// writes or that runs, with the arguments known so far, a search of the web
// (WEB_SEARCH), or null while it thinks.
export type Doing = Pick<ToolCall, "name" | "arguments"> | null;
export const WEB_SEARCH = "web_search";

// A skill as submit checked it: the review reads it, and a passed one is kept
// as it is.
export interface SkillSubmission {
  // One line of what it is for, which the conversation's LLM reads.
  summary: string;
  seconds: number;
  // skill.rb with the say strings that the nui reads, as the scenarios ran it.
  source: string;
  // What a call may give it. Missing in what a job handed in before 0011.
  args?: SkillArg[];
}
export type Submitted = { kind: "submitted" } & SkillSubmission;
export type NeedsPart = { kind: "needs_part"; name: string; why: string };
// What ask_question hands in: the job waits for the answer (questions.ts).
export type AskedQuestion = { kind: "question"; question: string; choices: string[] };

// What a turn came to: the work goes on, a skill was submitted for the
// review, a part that the nui does not have is missing, or a question waits
// for its answer. Whether the job
// ends with it is for the job to decide: after a review that asks for fixes,
// the work goes on from a submitted skill.
export type TurnOutcome = { kind: "continue" } | Submitted | NeedsPart | AskedQuestion;

export interface ToolResult {
  output: string;
  handedIn?: Submitted | NeedsPart | AskedQuestion;
  // The tool that the job may only run so often, when this call ran it. A
  // call refused before it ran is not counted.
  ran?: "simulations" | "fetches";
  // The job ended while the call ran: no more calls run in the turn.
  ended?: true;
}

// How often the tools ran that a job may only run so often.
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

// A turn as it is kept.
export interface KeptTurn {
  n: number;
  responseId: string;
  calls: ToolCall[];
  outputs: CallOutput[];
  usd: number;
  outcome: TurnOutcome;
}

// The questions.

// A question of the coding agent (see questions.ts).
export interface SkillCodingJobQuestion {
  id: string;
  question: string;
  // The one that the agent would take by itself first.
  choices: string[];
  // How often the nui was given it.
  asked: number;
  // Null until it was answered, and also when nobody did.
  answer: string | null;
}

// The reviews.

export const SkillReview = z.object({
  verdict: z.enum(["pass", "fix", "reject"]),
  reasons: z.array(z.string()),
  checks: z.object({
    matches_request: z.boolean(),
    speech_ok: z.boolean(),
    light_sound_ok: z.boolean(),
    ends: z.boolean(),
    server_calls_ok: z.boolean(),
    summary_matches: z.boolean(),
  }),
});
export type SkillReview = z.infer<typeof SkillReview>;

// Review k of a job, to be kept: verdict is null when the reviewer gave none,
// and then content has what it said instead.
export interface ReviewToKeep {
  k: number;
  verdict: SkillReview["verdict"] | null;
  content: SkillReview | { why: string };
  usd: number;
}

// What the dashboard shows of a job, besides its record.
export interface SkillCodingJobHistory {
  turns: { n: number; at: number; usd: number; searches: number; calls: ToolCall[]; outputs: CallOutput[]; outcome: TurnOutcome }[];
  // applied is false for a review that came after the job had ended, and
  // verdict is null when the reviewer gave none.
  reviews: { n: number; at: number; usd: number; applied: boolean; verdict: SkillReview["verdict"] | null; review: unknown }[];
  files: FileEntry[];
}
