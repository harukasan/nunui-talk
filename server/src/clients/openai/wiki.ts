import type OpenAI from "openai";
import type { FunctionTool } from "openai/resources/responses/responses";
import { costOf, PRICES, Usage } from "../../usage";
import type { ReasoningEffort } from "./generator";

// The LLM that writes the Wiki, on OpenAI's Responses API. Each turn goes on from
// the response before, as in skill-coding.ts.

export interface WikiCall {
  id: string;
  name: string;
  arguments: string;
}

// The first turn of a pass gets a text, and the next ones what the calls of the
// turn before returned, or a text when it called none.
export type WikiInput = { text: string } | { outputs: { id: string; output: string }[] };

// The LLM, which tests replace.
export interface WikiModel {
  turn(previousId: string | null, input: WikiInput): Promise<{ id: string; calls: WikiCall[]; usd: number }>;
}

export function openAIWikiModel(
  client: OpenAI,
  { model, effort, instructions, tools }: { model: string; effort?: ReasoningEffort; instructions: string; tools: FunctionTool[] },
): WikiModel {
  // A night stops at a cost, which needs the price.
  if (!PRICES[model]) throw new Error(`no price for ${model} in usage.ts`);
  return {
    async turn(previousId, input) {
      const response = await client.responses.create({
        model,
        instructions,
        ...(previousId ? { previous_response_id: previousId } : {}),
        input:
          "text" in input
            ? input.text
            : input.outputs.map(({ id, output }) => ({ type: "function_call_output" as const, call_id: id, output })),
        tools,
        ...(effort ? { reasoning: { effort } } : {}),
      });
      const usage = new Usage();
      usage.tokens(model, response.usage, response.service_tier);
      return {
        id: response.id,
        calls: response.output.flatMap((item) => (item.type === "function_call" ? [{ id: item.call_id, name: item.name, arguments: item.arguments }] : [])),
        usd: usage.toJSON().reduce((sum, used) => sum + (costOf(used) ?? 0), 0),
      };
    },
  };
}
