import { z } from "zod";
import { toHiragana } from "../aquestalk/normalize";

// Making a skill (わざ) starts only after the nui asked whether it may and the
// answer was yes. The LLM offers to make one with `proposal` in its reply; the
// server keeps the offer as a proposal and replies with a code of its own that
// asks, listens, and sends the proposal's id back with think. listen's answer
// is read by the server (confirm), so neither the nui nor a code that the LLM
// wrote can start a job: the LLM never sees the id, and the server refuses the
// signal unless it heard yes for that proposal just before.

// What the LLM writes to offer a new skill.
export const ProposedSkill = z.object({
  name: z.string().describe("つくるわざの名前。ひらがなだけの短いことば（2〜12文字）。空白や記号は入れない"),
  summary: z.string().describe("わざの使いみちを1行で（「みらくるらいとの音にあわせて光る」）"),
  request: z
    .string()
    .describe("つくる人への詳しい説明。相手が頼んだこと、いつ何をするか、光・音・セリフ、どうなったら終わるか、を書く"),
});
export type ProposedSkill = z.infer<typeof ProposedSkill>;

// The choices of the question, as the code of the server asks it.
export const CONFIRM_CHOICES = ["いいよ", "やめる"] as const;
// How long after the offer the answer counts.
export const CONFIRM_MS = 2 * 60_000;
// How long after the answer the signal from think counts.
export const SIGNAL_MS = 60_000;
// What think passes back, before the id of the proposal.
export const BUILD_SIGNAL = "__build__:";
// The states of a job that is not over: a nui has one at most.
export const OPEN_CODING_JOB_STATES = ["queued", "waiting_owner", "running", "reviewing"] as const;
// A job that is not over after this long is taken as stuck, and no longer
// keeps its nui from making another skill.
export const STUCK_CODING_JOB_MS = 60 * 60_000;

// The most characters of a name, a summary and a request.
const MAX_NAME = 12;
const MAX_SUMMARY = 200;
const MAX_REQUEST = 4000;

// The name of a skill as the server keeps it, or null when it cannot be one:
// hiragana only, so that the chip says it and Skill.run("名前") calls it.
export function skillNameOf(name: string): string | null {
  const kana = toHiragana(name.trim());
  return /^[ぁ-ゖー]+$/.test(kana) && [...kana].length <= MAX_NAME ? kana : null;
}

// The code that the server sends in place of the LLM's, to ask whether the
// nui may make the skill. Only the server writes BUILD_SIGNAL (see checked.ts).
export function confirmCode(name: string, proposalId: string): string {
  return [
    `say("${name}の/わざを/つくって/いい？")`,
    `if listen(${JSON.stringify(CONFIRM_CHOICES)}) == "${CONFIRM_CHOICES[0]}"`,
    `  think("${BUILD_SIGNAL}${proposalId}")`,
    "else",
    `  say("わかった、やめて/おくね。")`,
    "end",
  ].join("\n");
}
// About how long confirmCode runs, besides say and listen.
export const CONFIRM_SECONDS = 5;

export type ProposeResult = { id: string } | { busy: true };
export type StartResult = { started: true; codingJobId: string; name: string } | { started: false; why: "busy" | "unconfirmed" };

// The proposals and jobs of the nuis. Tests pass a fake.
export interface CodingJobs {
  // Keeps a proposal, unless the nui has a job that is not over.
  propose(nuiId: string | null, proposal: ProposedSkill & { name: string }): Promise<ProposeResult>;
  // Marks the newest proposal of the nui as confirmed, if it was offered just
  // before and was not confirmed yet, and returns its name, or null.
  confirm(nuiId: string | null): Promise<string | null>;
  // Starts the job of a confirmed proposal: queued, for the job runner.
  start(nuiId: string | null, proposalId: string): Promise<StartResult>;
}

// A nui without a client certificate is "", as in the skills.
const key = (nuiId: string | null) => nuiId ?? "";
const OPEN = OPEN_CODING_JOB_STATES.map((s) => `'${s}'`).join(", ");

export function storedCodingJobs(db: D1Database, now: () => number = Date.now): CodingJobs {
  const busy = async (nuiId: string) =>
    (await db
      .prepare(`SELECT 1 FROM coding_jobs WHERE nui_id = ? AND state IN (${OPEN}) AND started_at >= ? LIMIT 1`)
      .bind(nuiId, now() - STUCK_CODING_JOB_MS)
      .first()) !== null;
  return {
    async propose(nuiId, { name, summary, request }) {
      if (await busy(key(nuiId))) return { busy: true };
      const id = crypto.randomUUID();
      await db
        .prepare(
          "INSERT INTO skill_proposals (id, nui_id, name, summary, request, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(id, key(nuiId), name, summary.slice(0, MAX_SUMMARY), request.slice(0, MAX_REQUEST), now())
        .run();
      return { id };
    },
    async confirm(nuiId) {
      const at = now();
      const row = await db
        .prepare(
          `UPDATE skill_proposals SET confirmed_at = ?1
           WHERE id = (SELECT id FROM skill_proposals WHERE nui_id = ?2 AND created_at >= ?1 - ?3
                       ORDER BY created_at DESC, rowid DESC LIMIT 1)
             AND confirmed_at IS NULL
           RETURNING name`,
        )
        .bind(at, key(nuiId), CONFIRM_MS)
        .first<{ name: string }>();
      return row?.name ?? null;
    },
    async start(nuiId, proposalId) {
      const at = now();
      const codingJobId = crypto.randomUUID();
      // One statement, so that two signals cannot both start a job.
      const row = await db
        .prepare(
          `INSERT INTO coding_jobs (id, nui_id, proposal_id, kind, state, name, request, started_at)
           SELECT ?1, p.nui_id, p.id, 'create', 'queued', p.name, p.request, ?2
           FROM skill_proposals p
           WHERE p.id = ?3 AND p.nui_id = ?4 AND p.confirmed_at IS NOT NULL AND p.confirmed_at >= ?2 - ?5
             AND NOT EXISTS (SELECT 1 FROM coding_jobs j WHERE j.proposal_id = p.id)
             AND NOT EXISTS (SELECT 1 FROM coding_jobs j
                             WHERE j.nui_id = ?4 AND j.state IN (${OPEN}) AND j.started_at >= ?2 - ?6)
           RETURNING name`,
        )
        .bind(codingJobId, at, proposalId, key(nuiId), SIGNAL_MS, STUCK_CODING_JOB_MS)
        .first<{ name: string }>();
      if (row) return { started: true, codingJobId, name: row.name };
      return { started: false, why: (await busy(key(nuiId))) ? "busy" : "unconfirmed" };
    },
  };
}
