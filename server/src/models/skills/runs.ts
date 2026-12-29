import type { SkillRunResult } from "../../schema";

// How the skills went on the nui: NuiSkills.ran keeps it, and Skill.runs reads it.

export interface SkillRun {
  // The id of the compiled code that the nui ran, and the skill's name: two
  // skills with the same code have the same id.
  id: string;
  name: string;
  result: SkillRunResult;
  error?: string;
  ms: number;
}

// The runs of a version, for the dashboard.
export interface VersionRuns {
  number: number;
  counts: Record<SkillRunResult, number>;
  // Of the newest runs that had an error, newest first.
  errors: { error: string; ms: number; at: number }[];
}

// The most errors shown of a version.
export const MAX_ERRORS = 3;

// How many times a version ended so, and one of its errors, as they are read.
export type RunCount = { number: number; result: SkillRunResult; runs: number };
export type RunError = { number: number; error: string; ms: number; at: number };

export function versionRuns(counted: RunCount[], failed: RunError[]): VersionRuns[] {
  const versions = new Map<number, VersionRuns>();
  for (const { number, result, runs } of counted) {
    const version = versions.get(number) ?? { number, counts: { done: 0, error: 0, timeout: 0, stopped: 0 }, errors: [] };
    version.counts[result] = runs;
    versions.set(number, version);
  }
  for (const { number, ...error } of failed) {
    versions.get(number)?.errors.push(error);
  }
  return [...versions.values()];
}
