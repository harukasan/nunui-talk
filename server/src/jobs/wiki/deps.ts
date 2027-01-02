import OpenAI from "openai";
import type { ReasoningEffort } from "../../clients/openai/generator";
import { openAIWikiModel } from "../../clients/openai/wiki";
import instructions from "../../prompts/wiki.md";
import type { WikiDeps } from "./pass";
import { wikiTools } from "./tools";

// Writes the Wiki with OpenAI.
export function wikiDeps(env: Env): WikiDeps {
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  return {
    db: env.DB,
    model: (options) =>
      openAIWikiModel(client, {
        model: env.WIKI_MODEL || env.LLM_MODEL,
        effort: (env.WIKI_REASONING || undefined) as ReasoningEffort | undefined,
        instructions,
        tools: wikiTools(options),
      }),
  };
}
