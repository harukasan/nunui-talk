import { z } from "zod";
import { toHiragana } from "../aquestalk/normalize";
import { SkillCodingJob, OPEN_SKILL_CODING_JOB_STATES, STUCK_SKILL_CODING_JOB_MS, STUCK_SKILL_CODING_JOB_RESULT } from "./coding/states";
import { stuckSkillCodingJobNoticesStatement } from "./coding/notices";

// Making a skill (わざ) starts only after the nui asked whether it may and the
// answer was yes. The LLM offers to make one with `proposal` in its reply; the
// server keeps the offer as a proposal and replies with a code of its own that
// asks, listens, and on yes accepts the proposal by its id with
// Skill.accept_proposal (ぬいRPC skill.accept_proposal), which starts the
// coding job. Another answer than yes or no, such as a correction, goes back to
// the LLM, which may offer again. The LLM never sees the id, so a code that it
// wrote cannot start a job.

// What the LLM writes to offer a new skill. The server keeps it only as a
// SkillProposal, which SkillProposal.create makes after it checked it.
export const SkillProposalInput = z.object({
  name: z.string().describe("つくるわざの名前。ひらがなだけの短いことば（2〜12文字）。空白や記号は入れない"),
  summary: z.string().describe("わざの使いみちを1行で（「みらくるらいとの音にあわせて光る」）"),
  request: z
    .string()
    .describe("つくる人への詳しい説明。相手が頼んだこと、いつ何をするか、光・音・セリフ、どうなったら終わるか、を書く"),
});
export type SkillProposalInput = z.infer<typeof SkillProposalInput>;


// The choices of the question, as the code of the server asks it.
export const CONFIRM_CHOICES = ["いいよ", "やめる"] as const;
// The device API (`api` of talk and think) of a nui that has what confirmCode
// uses, Skill.accept_proposal (3) and other: of listen (4), and so may be
// offered to make a skill.
export const SKILL_PROPOSAL_API = 4;

// Whether the caller can run confirmCode, so that the reply may offer to make
// a skill.
export function acceptsProposals({ api }: { api?: number }): boolean {
  return (api ?? 1) >= SKILL_PROPOSAL_API;
}
// How long after the offer the nui may accept it.
export const ACCEPT_MS = 2 * 60_000;

// The fewest and the most characters of a name, and the most of a summary and
// a request.
const MIN_NAME = 2;
const MAX_NAME = 12;
const MAX_SUMMARY = 200;
const MAX_REQUEST = 4000;

// A checked proposal, which holds what the coding job needs: a name that the
// chip says and Skill.run("名前") calls, the use of the skill in one line, and
// the whole request, which is never cut. Only create makes one, so that what
// asks for a SkillProposal gets one that was checked, and not an object with
// the same fields.
export class SkillProposal {
  // Sets it apart from other objects of its fields; no field at run time.
  // oxlint-disable-next-line no-unused-private-class-members
  declare private readonly checked: true;

  private constructor(
    readonly name: string,
    readonly summary: string,
    readonly request: string,
  ) {}

  // The proposal that the LLM offered, checked and with its name in hiragana
  // (katakana becomes hiragana), or what is wrong with it, for the LLM to
  // write it again (Generator.fixProposal).
  static create(input: SkillProposalInput): SkillProposal | { problems: string[] } {
    const name = toHiragana(input.name.trim());
    const summary = input.summary.trim();
    const request = input.request.trim();
    const problems: string[] = [];
    const nameLength = [...name].length;
    if (!/^[ぁ-ゖー]+$/.test(name) || nameLength < MIN_NAME || nameLength > MAX_NAME) {
      problems.push(`name「${input.name}」: ひらがなだけで、${MIN_NAME}〜${MAX_NAME}文字にしてください`);
    }
    if (summary === "" || /[\r\n]/.test(summary) || [...summary].length > MAX_SUMMARY) {
      problems.push(`summary: 改行のない1行で、${MAX_SUMMARY}文字までにしてください`);
    }
    if (request === "" || [...request].length > MAX_REQUEST) {
      problems.push(`request: ${MAX_REQUEST}文字までにしてください。どうなったら終わるかも含めて、短くまとめてください`);
    }
    return problems.length > 0 ? { problems } : new SkillProposal(name, summary, request);
  }
}

// What the code of the server says when the coding job started, and when it
// could not start.
export const SKILL_CODING_JOB_STARTED = "わかった、つくって/みるね。できたら/おしえるね。";
export const SKILL_CODING_JOB_NOT_STARTED = "ごめんね、いまわ/つくれ/ないみたい。";
// What the nui says when the code of the server failed on it. That code is
// not given to the LLM to fix, since it holds the id of the proposal.
export const CONFIRM_FAILED = "ごめんね、うまく/できなかった。";

// Whether a code calls Skill.accept_proposal, which only the code of the server
// may.
export function usesAcceptProposal(code: string): boolean {
  return /\baccept_proposal\b/.test(code);
}

// The code that the server sends in place of the LLM's, to ask whether the
// nui may make the skill. Only the server writes Skill.accept_proposal (see
// checked.ts). Only yes accepts the proposal. An answer that is neither yes nor
// no (「算数じゃなくて、三択」) goes to the LLM with think, and nobody
// answering is a no.
export function confirmCode(name: string, proposalId: string): string {
  const [yes, no] = CONFIRM_CHOICES;
  return [
    `say("${name}の/わざを/つくって/いい？")`,
    `answer = listen(${JSON.stringify(CONFIRM_CHOICES)}, other: true)`,
    `if answer == "${yes}"`,
    `  if Skill.accept_proposal("${proposalId}")`,
    `    say("${SKILL_CODING_JOB_STARTED}")`,
    "  else",
    `    say("${SKILL_CODING_JOB_NOT_STARTED}")`,
    "  end",
    `elsif answer.nil? || answer == "${no}"`,
    `  say("わかった、やめて/おくね。")`,
    "else",
    `  think("わざ「${name}」をつくっていいかきいたら、「#{answer}」とこたえた")`,
    "end",
  ].join("\n");
}
// About how long confirmCode runs, besides say and listen.
export const CONFIRM_SECONDS = 5;

export type ProposeResult = { id: string } | { busy: true };
export type AcceptResult =
  | { accepted: true; skillCodingJobId: string; name: string }
  | { accepted: false; why: "busy" | "not_found" };

// The proposals of the nuis to make skills. Tests pass a fake.
export interface SkillProposals {
  // Keeps a proposal, unless the nui has a job that is not over.
  propose(nuiId: string | null, proposal: SkillProposal): Promise<ProposeResult>;
  // Accepts a proposal of the nui that was offered just before and starts its
  // coding job, queued and handed to the job runner, unless the nui has a job
  // that is not over. A proposal is accepted once at most. Throws when the
  // runner did not take it, and the job has failed; accepts when the runner
  // failed to answer but began the job.
  accept(nuiId: string | null, proposalId: string): Promise<AcceptResult>;
}

// A nui without a client certificate is "", as in the skills.
const key = (nuiId: string | null) => nuiId ?? "";
const OPEN = OPEN_SKILL_CODING_JOB_STATES.map((s) => `'${s}'`).join(", ");

// How long to wait before each new try of the batch that accepts a proposal,
// in milliseconds. The nui waits for the answer, so the waits are short.
const ACCEPT_RETRY_MS = [100, 400];

// Runs the batch again when it failed. D1 may have written it though its answer
// was lost, and then the job is queued but nobody would hand it to the runner:
// it would keep the nui from another one for STUCK_SKILL_CODING_JOB_MS. Only for
// statements that change nothing when they run again.
async function batchWithRetries(db: D1Database, statements: D1PreparedStatement[], skillCodingJobId: string): Promise<D1Result[]> {
  for (const wait of ACCEPT_RETRY_MS) {
    try {
      return await db.batch(statements);
    } catch (e) {
      console.warn({ skillCodingJobId, error: e instanceof Error ? e.message : String(e), retryMs: wait });
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return db.batch(statements);
}

// run hands a queued job to what runs it (the Workflow SKILL_CODING_JOB_WORKFLOW).
export function storedSkillProposals(
  db: D1Database,
  now: () => number = Date.now,
  run: (skillCodingJobId: string) => Promise<void> = async () => {},
): SkillProposals {
  const busy = async (nuiId: string) =>
    (await db
      .prepare(`SELECT 1 FROM skill_coding_jobs WHERE nui_id = ? AND state IN (${OPEN}) AND created_at >= ? LIMIT 1`)
      .bind(nuiId, now() - STUCK_SKILL_CODING_JOB_MS)
      .first()) !== null;
  return {
    async propose(nuiId, { name, summary, request }) {
      if (await busy(key(nuiId))) return { busy: true };
      const id = crypto.randomUUID();
      await db
        .prepare(
          "INSERT INTO skill_proposals (id, nui_id, name, summary, request, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(id, key(nuiId), name, summary, request, now())
        .run();
      return { id };
    },
    async accept(nuiId, proposalId) {
      const at = now();
      const skillCodingJobId = crypto.randomUUID();
      // One transaction, so that two calls cannot both start a job: the
      // proposal is marked first, and the job is made only for the mark. A
      // job of the nui that is not over after STUCK_SKILL_CODING_JOB_MS ends as
      // stuck in it, only when the proposal is accepted, so that the nui keeps
      // one job that is not over, and the nui tells of it as of a failed job.
      // The batch may run again: once it was written, it changes nothing and
      // finds the same job.
      const statements = [
        db
          .prepare(
            `UPDATE skill_proposals SET accepted_at = ?1
             WHERE id = ?2 AND nui_id = ?3 AND accepted_at IS NULL AND created_at >= ?1 - ?4
               AND NOT EXISTS (SELECT 1 FROM skill_coding_jobs j
                               WHERE j.nui_id = ?3 AND j.state IN (${OPEN}) AND j.created_at >= ?1 - ?5)`,
          )
          .bind(at, proposalId, key(nuiId), ACCEPT_MS, STUCK_SKILL_CODING_JOB_MS),
        db
          .prepare(
            `UPDATE skill_coding_jobs SET state = 'failed', ended_at = ?1, result = ?2
             WHERE nui_id = ?3 AND state IN (${OPEN}) AND created_at < ?1 - ?4
               AND EXISTS (SELECT 1 FROM skill_proposals p WHERE p.id = ?5 AND p.nui_id = ?3 AND p.accepted_at = ?1)
               AND NOT EXISTS (SELECT 1 FROM skill_coding_jobs j WHERE j.skill_proposal_id = ?5)`,
          )
          .bind(at, JSON.stringify(STUCK_SKILL_CODING_JOB_RESULT), key(nuiId), STUCK_SKILL_CODING_JOB_MS, proposalId),
        stuckSkillCodingJobNoticesStatement(db, key(nuiId), at),
        db
          .prepare(
            `INSERT INTO skill_coding_jobs (id, nui_id, skill_proposal_id, kind, state, name, request, created_at)
             SELECT ?1, p.nui_id, p.id, 'create', 'queued', p.name, p.request, ?2
             FROM skill_proposals p
             WHERE p.id = ?3 AND p.nui_id = ?4 AND p.accepted_at = ?2
               AND NOT EXISTS (SELECT 1 FROM skill_coding_jobs j WHERE j.skill_proposal_id = p.id)`,
          )
          .bind(skillCodingJobId, at, proposalId, key(nuiId)),
        db.prepare("SELECT name FROM skill_coding_jobs WHERE id = ?").bind(skillCodingJobId),
      ];
      const results = await batchWithRetries(db, statements, skillCodingJobId);
      const row = (results[results.length - 1].results as { name: string }[])[0];
      if (row) {
        try {
          await run(skillCodingJobId);
        } catch (e) {
          // A failed job does not keep the nui from offering again. The runner
          // may have begun the job though its answer was lost: then the job
          // goes on, and the proposal was accepted.
          const error = e instanceof Error ? e.message : String(e);
          if (await new SkillCodingJob(db, skillCodingJobId).failIfQueued(error, now())) throw e;
          console.warn({ skillCodingJobId, error, began: true });
        }
        return { accepted: true, skillCodingJobId, name: row.name };
      }
      return { accepted: false, why: (await busy(key(nuiId))) ? "busy" : "not_found" };
    },
  };
}
