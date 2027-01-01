import type { CallOutput, Doing, KeptTurn, SkillCodingJobQuestion, SkillCodingJobRecord, SkillCodingJobResult, ToolCall, TurnOutcome } from "./values";


// The rows of the tables of a coding job, and the values that they are.

export type JobRow = {
  id: string;
  nui_id: string;
  kind: "create" | "repair";
  name: string;
  request: string;
  state: string;
  skill_id: number | null;
  turns: number;
  usd: number;
  created_at: number;
  ended_at: number | null;
  result: string | null;
  doing: string | null;
};

export const recordOf = (row: JobRow): SkillCodingJobRecord => ({
  id: row.id,
  nuiId: row.nui_id,
  kind: row.kind,
  name: row.name,
  request: row.request,
  state: row.state,
  skillId: row.skill_id,
  turns: row.turns,
  usd: row.usd,
  createdAt: row.created_at,
  endedAt: row.ended_at,
  result: row.result === null ? null : (JSON.parse(row.result) as SkillCodingJobResult),
  doing: row.doing === null ? null : (JSON.parse(row.doing) as Doing),
});

export type TurnRow = { n: number; response_id: string; calls: string; outputs: string; usd: number; outcome: string };

export const turnOf = (row: TurnRow): KeptTurn => ({
  n: row.n,
  responseId: row.response_id,
  calls: JSON.parse(row.calls) as ToolCall[],
  outputs: JSON.parse(row.outputs) as CallOutput[],
  usd: row.usd,
  outcome: JSON.parse(row.outcome) as TurnOutcome,
});

export type QuestionRow = { id: string; question: string; choices: string; asked: number; answer: string | null };

export const questionOf = (row: QuestionRow): SkillCodingJobQuestion => ({
  id: row.id,
  question: row.question,
  choices: JSON.parse(row.choices) as string[],
  asked: row.asked,
  answer: row.answer,
});
