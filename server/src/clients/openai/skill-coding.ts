import type OpenAI from "openai";
import type { ResponseStreamEvent } from "openai/resources/responses/responses";
import type { ReasoningEffort } from "./generator";
import { costOf, PRICES, Usage } from "../../usage";
import { SKILL_CODING_INSTRUCTIONS, type SkillCodingModel } from "../../jobs/skill-coding/agent";
import { TOOLS } from "../../jobs/skill-coding/tools";
import { askTraced } from "./traced";
import { type Doing, type ToolCall, WEB_SEARCH } from "../../models/skill-coding-job/values";

// The one who makes a skill on OpenAI's Responses API. Each turn goes on from
// the response before (previous_response_id), so OpenAI keeps the whole
// conversation and the server keeps only the calls and their outputs.

// OpenAI's own web search. The results come in the response, as material.
const WEB_SEARCH_TOOL = { type: "web_search" as const };

// The tools whose calls take the LLM long to write.
const WRITING_TOOLS: ReadonlySet<string> = new Set(["write_file", "patch_file"]);
// The path in the arguments of such a call, which comes first and is written
// long before the rest (the LLM keeps the order of the tool's parameters).
const PATH = /^\s*\{\s*"path"\s*:\s*("(?:[^"\\]|\\.)*")/;

// Tells what the LLM is at from the events of its stream.
export function doingOf(onDoing: (doing: Doing) => void): (event: ResponseStreamEvent) => void {
  // The calls that write a file whose path is not known yet, by the place of
  // the call in the output.
  const calls = new Map<number, { name: string; arguments: string }>();
  return (event) => {
    if (event.type === "response.output_item.added") {
      const { item } = event;
      if (item.type === "reasoning") onDoing(null);
      if (item.type === "web_search_call") onDoing({ name: WEB_SEARCH, arguments: "{}" });
      if (item.type === "function_call" && WRITING_TOOLS.has(item.name)) calls.set(event.output_index, { name: item.name, arguments: "" });
    }
    if (event.type === "response.function_call_arguments.delta") {
      const call = calls.get(event.output_index);
      if (!call) return;
      call.arguments += event.delta;
      const path = PATH.exec(call.arguments)?.[1];
      if (path === undefined) return;
      calls.delete(event.output_index);
      onDoing({ name: call.name, arguments: `{"path":${path}}` });
    }
  };
}

export function openAISkillCoding(client: OpenAI, model: string, effort?: ReasoningEffort): SkillCodingModel {
  // The jobs stop at a cost (SKILL_CODING_JOB_MAX_USD), which needs the price.
  if (!PRICES[model]) throw new Error(`no price for ${model} in usage.ts`);
  return {
    async turn({ previousId, request, outputs, message, searches }, onDoing) {
      const input =
        outputs && outputs.length > 0
          ? outputs.map((o) => ({ type: "function_call_output" as const, call_id: o.id, output: o.output }))
          : (request ?? message ?? "");
      const { response, trace } = await askTraced(
        client,
        {
          model,
          instructions: SKILL_CODING_INSTRUCTIONS,
          ...(previousId ? { previous_response_id: previousId } : {}),
          input,
          tools: [...TOOLS, ...(searches > 0 ? [WEB_SEARCH_TOOL] : [])],
          // max_tool_calls counts the calls of OpenAI's own tools, which is
          // only the search here.
          ...(searches > 0 ? { max_tool_calls: searches } : {}),
        },
        effort,
        typeof input === "string" ? input : null,
        onDoing && doingOf(onDoing),
      );
      const calls: ToolCall[] = [];
      let searched = 0;
      for (const item of response.output) {
        if (item.type === "function_call") calls.push({ id: item.call_id, name: item.name, arguments: item.arguments });
        if (item.type === "web_search_call") searched += 1;
      }
      const usage = new Usage();
      usage.tokens(model, response.usage);
      usage.calls("web_search", searched);
      let usd = 0;
      for (const entry of usage.toJSON()) usd += costOf(entry) ?? 0;
      return { id: response.id, calls, searches: searched, usd, trace };
    },
  };
}
