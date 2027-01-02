import OpenAI from "openai";
import type { ReasoningEffort } from "./clients/openai/generator";
import { openAIVerseWriter } from "./clients/openai/verse";
import { visitVerse } from "./jobs/verse/visit";
import { AiMember } from "./models/verse/ai-member";
import { costOf, Usage } from "./usage";

// When the nui comes to nunui-verse: every hour, and when the owner calls it.

// The hours in Japan when it may also write a post of its own.
const SPEAKS_UP_AT = [8, 13, 19];
const JST_HOURS = 9;
const HOUR_MS = 3_600_000;

// The Worker may go on for 30 s after the response.
const ANSWER_MS = 25_000;

export async function visitOnTheHour(env: Env, at: number): Promise<void> {
  const hour = (Math.floor(at / HOUR_MS) + JST_HOURS) % 24;
  await visit(env, SPEAKS_UP_AT.includes(hour), { timeout: 120_000, maxRetries: 2 });
}

// When it fails, the post stays new, and the nui answers on the hour.
export async function answerOwner(env: Env): Promise<void> {
  try {
    await visit(env, false, { timeout: ANSWER_MS, maxRetries: 0 });
  } catch (e) {
    console.error("the nui did not answer on nunui-verse", e);
  }
}

async function visit(env: Env, speaksUp: boolean, patience: { timeout: number; maxRetries: number }): Promise<void> {
  if (env.VERSE_NUNUI !== "true") return;
  const usage = new Usage();
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, ...patience });
  const write = openAIVerseWriter(client, env.LLM_MODEL, (env.LLM_REASONING || undefined) as ReasoningEffort | undefined, usage);
  const visited = await visitVerse({ db: env.DB, member: new AiMember(env.DB, "nunui"), write }, speaksUp);
  if (visited) console.log({ verse: "nunui", ...visited, usd: usage.toJSON().reduce((sum, used) => sum + (costOf(used) ?? 0), 0) });
}
