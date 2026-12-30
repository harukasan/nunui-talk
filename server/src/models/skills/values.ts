import type { SkillArg } from "./args";

// わざ: code that a nui keeps by name and runs when it is asked to, written
// by hand in the dashboard for now. Each nui has its own; deviceId is the name
// in the certificate of the nui that made it (see auth.ts; "" without mTLS),
// and stays its maker if skills come to be shared. They are in the D1 database
// of the long-term memory (see skill.ts), with all their versions, so that one
// can be rolled back. Nothing here uses the database.

// draft is not used yet; trial and active can be called from a reply.
export const SKILL_STATES = ["draft", "trial", "active", "stopped"] as const;
export type SkillState = (typeof SKILL_STATES)[number];

export interface SkillFields {
  id: number;
  deviceId: string;
  name: string;
  state: SkillState;
  // The number of the version that runs.
  activeVersion: number;
  createdAt: number;
  updatedAt: number;
  // When it was deleted, or null. A deleted skill is only for the dashboard to
  // restore: a reply cannot call it, and its name is free.
  deletedAt: number | null;
}

export interface SkillVersion {
  id: number;
  skillId: number;
  number: number;
  // One line of what it is for, which the LLM reads.
  summary: string;
  source: string;
  // What a call may give it, or [].
  args: SkillArg[];
  seconds: number;
  note: string | null;
  // JSON of the AI review that passed it (src/jobs/skill-coding/review.ts), or null.
  review: string | null;
  createdAt: number;
}

export type SkillWithVersion = SkillFields & { version: SkillVersion };

// What the LLM reads of a skill.
export interface SkillSummary {
  name: string;
  summary: string;
  // The seconds of the version that runs, which a code that runs the skill
  // with Skill.run adds to its own.
  seconds?: number;
  // What a call may give it, if anything.
  args?: SkillArg[];
}

// A summary is one line that the conversation's LLM reads among its
// instructions: what it says must be checked before it is kept.
export const MAX_SKILL_SUMMARY = 200;

// Why a summary cannot be kept, for the one who wrote it, or null.
export function skillSummaryProblem(summary: string): string | null {
  if (summary.trim() === "") return "使いみちが空です。";
  if (/[\r\n]/.test(summary.trim())) return "使いみちは改行のない1行にします。";
  if ([...summary.trim()].length > MAX_SKILL_SUMMARY) return `使いみちは${MAX_SKILL_SUMMARY}文字までです。`;
  // Where a fact comes from is for the reviewer, not for the conversation's LLM.
  if (/https?:\/\//i.test(summary)) return "使いみちにURLは入れません。わざがすることだけを書きます。";
  return null;
}

// The states that a reply can call.
export const USABLE_STATES: readonly SkillState[] = ["trial", "active"];

// The most skills the LLM reads in each reply.
export const MAX_USABLE_SKILLS = 30;
