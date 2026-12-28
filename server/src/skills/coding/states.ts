// The states of a coding job (skill_coding_jobs.state) that other modules share.
// It imports nothing, so that importing it makes no import cycle.

// The states of a job that is not over: a nui has one at most.
export const OPEN_SKILL_CODING_JOB_STATES = ["queued", "waiting_owner", "running", "reviewing"] as const;
// A job that is not over after this long is taken as stuck, and no longer
// keeps its nui from making another skill: it ends (failed, with
// STUCK_SKILL_CODING_JOB_RESULT) when the nui accepts another proposal.
export const STUCK_SKILL_CODING_JOB_MS = 60 * 60_000;
export const STUCK_SKILL_CODING_JOB_RESULT = { kind: "stuck" } as const;
