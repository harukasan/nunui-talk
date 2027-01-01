import OpenAI from "openai";
import type { Response, ResponseCreateParamsNonStreaming, ResponseStreamEvent } from "openai/resources/responses/responses";
import type { Trace } from "../../models/skill-coding-job/traces";
import type { ReasoningEffort } from "./generator";

// Asks an LLM that makes or reviews a skill, and tells why it answered so.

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
