import type OpenAI from "openai";
import type { ReasoningEffort } from "../../llm/generator";
import { costOf, PRICES, Usage } from "../../usage";
import { SKILL_CODING_INSTRUCTIONS, type SkillCodingModel, type ToolCall } from "./agent";
import { TOOLS } from "./tools";
import { askTraced } from "./traces";

// The one who makes a skill on OpenAI's Responses API. Each turn goes on from
// the response before (previous_response_id), so OpenAI keeps the whole
// conversation and the server keeps only the calls and their outputs.

// OpenAI's own web search. The results come in the response, as material.
const WEB_SEARCH_TOOL = { type: "web_search" as const };

export function openAISkillCoding(client: OpenAI, model: string, effort?: ReasoningEffort): SkillCodingModel {
  // The jobs stop at a cost (SKILL_CODING_JOB_MAX_USD), which needs the price.
  if (!PRICES[model]) throw new Error(`no price for ${model} in usage.ts`);
  return {
    async turn({ previousId, request, outputs, message, searches }) {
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
