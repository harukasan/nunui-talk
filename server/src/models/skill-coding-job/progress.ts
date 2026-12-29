import { markdownHtml, reasonsHtml } from "../../views/markdown";
import type { SkillTables } from "../skills/store";
import { WEB_SEARCH } from "../../jobs/skill-coding/agent";
import { SkillCodingJob, type SkillCodingJobHistory, type SkillCodingJobRecord, type SkillCodingJobResult } from "./job";
import type { SkillReview } from "../../jobs/skill-coding/review";
import { tracesOf } from "./traces";
import { wasNotRun } from "../../jobs/skill-coding/turn";

// How a coding job goes on, for the conversation page of the dashboard, which
// reads it again and again until the job is over: what each turn did, and what
// each review said, in order, what it is at now, and then the skill that it
// made.

export type SkillCodingJobStep =
  // did tells in Japanese what each call of the turn did, without those that
  // did not run. thinkingHtml is the summary of what the LLM thought before,
  // while it is kept.
  | { kind: "turn"; n: number; at: number; did: string[]; thinkingHtml?: string }
  // verdict is null when the reviewer gave none.
  | { kind: "review"; n: number; at: number; verdict: SkillReview["verdict"] | null; reasonsHtml: string; thinkingHtml?: string };

export interface SkillCodingJobProgress {
  name: string;
  state: string;
  createdAt: number;
  endedAt: number | null;
  requestHtml: string;
  steps: SkillCodingJobStep[];
  // What it does after those steps, in Japanese, and null once it is over.
  now: string | null;
  // How the job ended, and null before that and for a stopped job.
  result: Exclude<SkillCodingJobResult, { kind: "submitted" }> | null;
  // The skill that the job saved, as it saved it.
  skill: { number: number; summary: string; source: string } | null;
}

export async function skillCodingJobProgress(db: D1Database, skills: SkillTables, id: string): Promise<SkillCodingJobProgress | null> {
  // The job first: once it is over, its turns and reviews are all kept.
  const codingJob = new SkillCodingJob(db, id);
  const job = await codingJob.record();
  const history = job && (await codingJob.history());
  if (!history) return null;
  // The skill before its review is a result too, which is not over.
  const result = job.result === null || job.result.kind === "submitted" ? null : job.result;
  const version = result?.kind === "saved" ? await skills.version(job.nuiId, job.name, result.version) : null;
  const traces = await tracesOf(db, id);
  const thinking = (role: "agent" | "reviewer", n: number) => {
    const text = traces.find((t) => t.role === role && t.n === n)?.thinking;
    return text ? { thinkingHtml: markdownHtml(text) } : {};
  };
  const steps: SkillCodingJobStep[] = [
    ...history.turns.map((turn) => ({ kind: "turn" as const, n: turn.n, at: turn.at, did: didIn(turn), ...thinking("agent", turn.n) })),
    // Without those that came after the job had ended.
    ...history.reviews
      .filter((r) => r.applied)
      .map(({ n, at, verdict, review }) => ({ kind: "review" as const, n, at, verdict, reasonsHtml: reasonsHtml(review), ...thinking("reviewer", n) })),
  ];
  return {
    name: job.name,
    state: job.state,
    createdAt: job.createdAt,
    endedAt: job.endedAt,
    requestHtml: markdownHtml(job.request),
    // The sort is stable: a turn goes before the review of the same moment.
    steps: steps.sort((a, b) => a.at - b.at),
    now: nowIn(job),
    result,
    skill: version && { number: version.number, summary: version.summary, source: version.source },
  };
}

function nowIn({ state, doing }: SkillCodingJobRecord): string | null {
  switch (state) {
    case "queued":
      return "はじまるのを待っている";
    case "waiting_owner":
      return "質問の答えを待っている";
    case "running":
      return doing ? whatCallDoes(doing) : "考えている";
    case "reviewing":
      return "AIがレビューしている";
    default:
      return null;
  }
}

const FAILED = "（うまくいかなかった）";

function didIn({ searches, calls, outputs, outcome }: SkillCodingJobHistory["turns"][number]): string[] {
  const submitted = outcome.kind === "submitted";
  const did = calls.flatMap((call, i) => {
    const output = outputs[i]?.output;
    if (output !== undefined && wasNotRun(output)) return [];
    // A submit that the turn did not end with failed.
    const ok = succeeded(output) && (call.name !== "submit" || submitted);
    return [whatCallDid(call) + (ok ? "" : FAILED)];
  });
  return searches > 0 ? [`インターネットで${searches}回調べた`, ...did] : did;
}

// Whether a tool did what it was asked (see runTool): the simulator answers
// with its record, also of a code that failed in it.
function succeeded(output: string | undefined): boolean {
  if (output === undefined || /^(エラー|構文エラー):/.test(output)) return false;
  return !output.startsWith('{"ok":false');
}

function whatCallDid(call: { name: string; arguments: string }): string {
  const args = argumentsOf(call.arguments);
  const path = args.path ?? "ファイル";
  switch (call.name) {
    case "list_files":
      return "ファイルの一覧を見た";
    case "read_file":
      return `${path} を読んだ`;
    case "write_file":
      return `${path} を書いた`;
    case "patch_file":
      return `${path} を直した`;
    case "delete_file":
      return `${path} を消した`;
    case "device_api":
      return "デバイスAPIの説明を読んだ";
    case "check_syntax":
      return `${path} の構文を調べた`;
    case "simulate":
      return `シミュレーターでためした（${args.scenario ?? "シナリオ"}）`;
    case "fetch_page":
      return `ページを読んだ（${args.url ?? "URL"}）`;
    case "github_files":
      return `GitHubのファイルを探した（${args.repo ?? "リポジトリ"}）`;
    case "github_read":
      return `GitHubのファイルを読んだ（${args.repo ?? "リポジトリ"} の ${path}）`;
    case "github_search":
      return `GitHubのコードを検索した（${args.repo ?? "リポジトリ"}: ${args.query ?? ""}）`;
    case "needs_part":
      return "足りない部品を伝えた";
    case "ask_question":
      return `「${(args.question ?? "").replaceAll("/", "")}」と聞いた`;
    case "submit":
      return "わざをレビューに出した";
    default:
      return call.name;
  }
}

// The same for a call that is not over yet: one of those that take a while
// (REQUESTING_TOOLS, and the ones that openai.ts tells of).
function whatCallDoes(call: { name: string; arguments: string }): string {
  const args = argumentsOf(call.arguments);
  const path = args.path ?? "ファイル";
  switch (call.name) {
    case "write_file":
      return `${path} を書いている`;
    case "patch_file":
      return `${path} を直している`;
    case "simulate":
      return `シミュレーターでためしている（${args.scenario ?? "シナリオ"}）`;
    case "submit":
      return "レビューに出す前に、わざをたしかめている";
    case WEB_SEARCH:
      return "インターネットで調べている";
    case "fetch_page":
      return `ページを読んでいる（${args.url ?? "URL"}）`;
    case "github_files":
      return `GitHubのファイルを探している（${args.repo ?? "リポジトリ"}）`;
    case "github_read":
      return `GitHubのファイルを読んでいる（${args.repo ?? "リポジトリ"} の ${path}）`;
    case "github_search":
      return `GitHubのコードを検索している（${args.repo ?? "リポジトリ"}: ${args.query ?? ""}）`;
    default:
      return "考えている";
  }
}

// The arguments that are strings; none when they are not JSON.
function argumentsOf(text: string): Record<string, string | undefined> {
  try {
    const args = JSON.parse(text) as Record<string, unknown> | null;
    return Object.fromEntries(Object.entries(args ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}
