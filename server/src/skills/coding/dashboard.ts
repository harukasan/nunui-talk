import { SkillCodingJob, type SkillCodingJobHistory } from "./job";

// What the skills page of the dashboard shows of the turns, reviews and files
// of a coding job.

// The most characters of each argument and output of a call that the page
// shows; the files are in the working folder.
const MAX_SHOWN = 2000;

export interface SkillCodingJobDetail extends Omit<SkillCodingJobHistory, "turns"> {
  turns: { n: number; at: number; usd: number; searches: number; calls: { name: string; arguments: string; output: string }[] }[];
}

const cut = (text: string) => (text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…（${text.length}文字）` : text);

// Null if there is no such job.
export async function skillCodingJobDetail(db: D1Database, skillCodingJobId: string): Promise<SkillCodingJobDetail | null> {
  const history = await new SkillCodingJob(db, skillCodingJobId).history();
  if (history === null) return null;
  return {
    ...history,
    turns: history.turns.map(({ calls, outputs, outcome: _, ...turn }) => ({
      ...turn,
      calls: calls.map((call, i) => ({ name: call.name, arguments: cut(call.arguments), output: cut(outputs[i]?.output ?? "") })),
    })),
  };
}
