import OpenAI from "openai";
import type { Response, ResponseCreateParamsNonStreaming, ResponseStreamEvent } from "openai/resources/responses/responses";
import type { ReasoningEffort } from "../../clients/openai/generator";

// Why the coding agent and the reviewer did what they did, and what they were
// told, kept for some weeks to make them better. This is the only file that
// reads and writes skill_coding_job_traces and skill_coding_prompts. A job does
// not need them: one that cannot be kept is only logged.

export const TRACE_DAYS = 30;
const TRACE_MS = TRACE_DAYS * 24 * 60 * 60_000;
// The most characters of a text, so that a trace fits in a row of D1
// (2,000,000 bytes), of which a character takes up to 3.
const MAX_TEXT = 400_000;

export type TraceRole = "agent" | "reviewer";

// One answer of the LLM, as skill_coding_job_traces keeps it.
export interface Trace {
  model: string;
  effort: string | null;
  // JSON of the instructions and the tools.
  prompt: string;
  // Null for the outputs of the turn before.
  input: string | null;
  thinking: string | null;
  said: string | null;
  searches: object[];
  tokens: { input: number; cached: number; output: number; reasoning: number } | null;
  ms: number;
}

// Whether OpenAI refused to summarize the reasoning, which it does for an
// organization that is not verified: this isolate asks without it from then on.
let summaryRefused = false;

const refusesSummary = (e: unknown) =>
  e instanceof OpenAI.APIError && e.status === 400 && (e.param?.startsWith("reasoning.summary") === true || /reasoning summar/i.test(e.message));

// Asks the LLM, with a summary of its reasoning if OpenAI gives one, and
// returns the response with its trace. input is what the trace keeps of what
// the LLM is given. With onEvent the response is streamed, and onEvent hears
// each event of it.
export async function askTraced(
  client: OpenAI,
  body: Omit<ResponseCreateParamsNonStreaming, "reasoning">,
  effort: ReasoningEffort | undefined,
  input: string | null,
  onEvent?: (event: ResponseStreamEvent) => void,
): Promise<{ response: Response; trace: Trace }> {
  const ask = async (summary: boolean) => {
    const reasoning = { ...(effort ? { effort } : {}), ...(summary ? { summary: "auto" as const } : {}) };
    const params = { ...body, ...(Object.keys(reasoning).length > 0 ? { reasoning } : {}) };
    return onEvent ? streamed(await client.responses.create({ ...params, stream: true }), onEvent) : client.responses.create(params);
  };
  let started = Date.now();
  let response: Response;
  try {
    response = await ask(!summaryRefused);
  } catch (e) {
    if (summaryRefused || !refusesSummary(e)) throw e;
    console.warn({ reasoningSummary: "refused", error: (e as Error).message });
    summaryRefused = true;
    // The refused request did not reach the model, and cost nothing.
    started = Date.now();
    response = await ask(false);
  }
  return { response, trace: traceOf(response, body, effort, input, Date.now() - started) };
}

// The whole response, which the last event of the stream has, however it ended:
// the same as without a stream.
async function streamed(events: AsyncIterable<ResponseStreamEvent>, onEvent: (event: ResponseStreamEvent) => void): Promise<Response> {
  let response: Response | null = null;
  // Read to its end: leaving it would abort the request.
  for await (const event of events) {
    if (event.type === "response.completed" || event.type === "response.incomplete" || event.type === "response.failed") response = event.response;
    onEvent(event);
  }
  if (!response) throw new Error("the stream of OpenAI ended before the response did");
  return response;
}

function traceOf(response: Response, body: Omit<ResponseCreateParamsNonStreaming, "reasoning">, effort: string | undefined, input: string | null, ms: number): Trace {
  const thinking: string[] = [];
  const said: string[] = [];
  const searches: object[] = [];
  for (const item of response.output ?? []) {
    if (item.type === "reasoning") for (const part of item.summary ?? []) thinking.push(part.text);
    if (item.type === "message") for (const part of item.content) said.push(part.type === "refusal" ? part.refusal : part.text);
    if (item.type === "web_search_call" && item.action) searches.push(item.action);
  }
  const { usage } = response;
  return {
    model: String(body.model),
    effort: effort ?? null,
    prompt: JSON.stringify({ instructions: body.instructions ?? null, tools: body.tools ?? [] }),
    input,
    thinking: thinking.join("\n\n") || null,
    said: said.join("\n\n") || null,
    searches,
    tokens: usage
      ? {
          input: usage.input_tokens,
          cached: usage.input_tokens_details?.cached_tokens ?? 0,
          output: usage.output_tokens,
          reasoning: usage.output_tokens_details?.reasoning_tokens ?? 0,
        }
      : null,
    ms,
  };
}

const cut = (text: string | null) => (text !== null && text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…（${text.length}文字）` : text);

async function idOf(prompt: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(prompt));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Keeps the trace of turn or review n of a job, and deletes those that are
// older than TRACE_DAYS. Never fails, so that a job goes on without it. A step
// that asks the LLM again keeps the last answer, which the job goes on from.
export async function keepTrace(db: D1Database, skillCodingJobId: string, role: TraceRole, n: number, trace: Trace | undefined, now: number): Promise<void> {
  if (!trace) return;
  try {
    const promptId = await idOf(trace.prompt);
    const { tokens } = trace;
    await db.batch([
      db.prepare("DELETE FROM skill_coding_job_traces WHERE at < ?").bind(now - TRACE_MS),
      db.prepare("INSERT INTO skill_coding_prompts (id, prompt, created_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING").bind(promptId, trace.prompt, now),
      db
        .prepare(
          `INSERT OR REPLACE INTO skill_coding_job_traces
             (skill_coding_job_id, role, n, model, effort, prompt_id, input, thinking, said, searches, input_tokens, cached_tokens, output_tokens, reasoning_tokens, ms, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          skillCodingJobId,
          role,
          n,
          trace.model,
          trace.effort,
          promptId,
          cut(trace.input),
          cut(trace.thinking),
          cut(trace.said),
          JSON.stringify(trace.searches),
          tokens?.input ?? null,
          tokens?.cached ?? null,
          tokens?.output ?? null,
          tokens?.reasoning ?? null,
          trace.ms,
          now,
        ),
      db.prepare("DELETE FROM skill_coding_prompts WHERE NOT EXISTS (SELECT 1 FROM skill_coding_job_traces t WHERE t.prompt_id = skill_coding_prompts.id)"),
    ]);
  } catch (e) {
    console.warn({ skillCodingJobId, role, n, traceNotKept: e instanceof Error ? e.message : String(e) });
  }
}

// A trace as the dashboard lists it: without the prompt and the input, which
// promptText reads.
export interface KeptTrace {
  role: TraceRole;
  n: number;
  model: string;
  effort: string | null;
  promptId: string;
  thinking: string | null;
  said: string | null;
  searches: object[];
  tokens: Trace["tokens"];
  ms: number;
}

type TraceRow = Omit<KeptTrace, "promptId" | "searches" | "tokens"> & {
  prompt_id: string;
  searches: string;
  input_tokens: number | null;
  cached_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
};

export async function tracesOf(db: D1Database, skillCodingJobId: string): Promise<KeptTrace[]> {
  const { results } = await db
    .prepare(
      `SELECT role, n, model, effort, prompt_id, thinking, said, searches, input_tokens, cached_tokens, output_tokens, reasoning_tokens, ms
       FROM skill_coding_job_traces WHERE skill_coding_job_id = ? ORDER BY role, n`,
    )
    .bind(skillCodingJobId)
    .all<TraceRow>();
  return results.map(({ prompt_id, searches, input_tokens, cached_tokens, output_tokens, reasoning_tokens, ...row }) => ({
    ...row,
    promptId: prompt_id,
    searches: JSON.parse(searches) as object[],
    tokens: input_tokens === null ? null : { input: input_tokens, cached: cached_tokens ?? 0, output: output_tokens ?? 0, reasoning: reasoning_tokens ?? 0 },
  }));
}

// What the LLM was told in turn or review n, as text to read, or null when
// there is no trace of it.
export async function promptText(db: D1Database, skillCodingJobId: string, role: TraceRole, n: number): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT p.prompt, t.input FROM skill_coding_job_traces t JOIN skill_coding_prompts p ON p.id = t.prompt_id
       WHERE t.skill_coding_job_id = ? AND t.role = ? AND t.n = ?`,
    )
    .bind(skillCodingJobId, role, n)
    .first<{ prompt: string; input: string | null }>();
  if (!row) return null;
  const { instructions, tools } = JSON.parse(row.prompt) as { instructions: string | null; tools: object[] };
  return [
    "===== 指示 =====",
    instructions ?? "",
    "===== ツール =====",
    tools.length > 0 ? JSON.stringify(tools, null, 2) : "（なし）",
    "===== 渡した内容 =====",
    row.input ?? "（前のターンのツールの結果）",
  ].join("\n\n");
}
