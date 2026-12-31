import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { dashboardStore } from "../../src/models/conversation/store";
import { openAIDeps, Subrequests } from "../../src/deps";
import { handle } from "../../src/index";
import { speakable } from "../../src/models/reply/reply";
import { writeEpisodes } from "../../src/models/memory/episodes";
import type { TalkResponse } from "../../src/schema";
import { costOf, type ResponseUsage, Usage } from "../../src/usage";
import type { Case } from "./cases";
import { EPISODES, eventsOf } from "./episodes";
import { type Score, score } from "./score";

export interface Result extends Score {
  stage: Case["stage"];
  ask: string;
  // Whether the nui had the memory of episodes.ts.
  memory: boolean;
  speech: string;
  code: string | null;
  // The tools that the LLM called, in order.
  tools: string[];
  // Until the speech was written, when the nui starts to speak.
  speechMs: number;
  ms: number;
  // The input tokens of LLM_MODEL, and how many of them the prompt cache served.
  input: number;
  cachedInput: number;
  usd: number;
}

// The nui that has the memory. The ones that do not are new for each question.
export const NUI = "eval-nui";

export async function remember(env: Env, now = Date.now()): Promise<void> {
  const episodes = EPISODES.map((episode) => ({ id: crypto.randomUUID(), events: eventsOf(episode, NUI, now) }));
  await writeEpisodes(env.DB, episodes);
}

interface ResponseBody {
  output?: { type: string; name?: string }[];
  usage?: ResponseUsage;
  service_tier?: string | null;
}

// The response of the Responses API, also from the last event of a stream.
async function bodyOf(response: Response): Promise<ResponseBody | null> {
  const text = await response.text();
  if (!response.headers.get("content-type")?.includes("text/event-stream")) return JSON.parse(text) as ResponseBody;
  for (const line of text.split("\n").reverse()) {
    if (!line.startsWith("data: {")) continue;
    const event = JSON.parse(line.slice("data: ".length)) as { response?: ResponseBody };
    if (event.response) return event.response;
  }
  return null;
}

// Sends the requests to OpenAI on, and keeps what they did.
class Watched extends Subrequests {
  readonly tools: string[] = [];
  readonly usage = new Usage();
  // Read beside the Worker, which must not wait for the end of a stream.
  private readonly reading: Promise<void>[] = [];

  constructor(send: typeof fetch) {
    super();
    // The Worker calls the same property.
    (this as { fetch: typeof fetch }).fetch = async (input, init) => {
      const response = await send(input, init);
      const { model } = JSON.parse((init?.body as string | undefined) ?? "{}") as { model?: string };
      this.reading.push(this.read(model, response.clone()));
      return response;
    };
  }

  // Waits until everything the requests did is in tools and usage.
  async done(): Promise<void> {
    await Promise.all(this.reading);
  }

  private async read(model: string | undefined, response: Response): Promise<void> {
    const body = await bodyOf(response).catch(() => null);
    if (model) this.usage.tokens(model, body?.usage, body?.service_tier);
    for (const item of body?.output ?? []) {
      if (item.type === "function_call" && item.name) this.tools.push(item.name);
      if (item.type === "web_search_call") {
        this.tools.push("web_search");
        this.usage.calls("web_search", 1);
      }
    }
  }
}

// How long ago what was said before a question was. The day that a question of the
// stage "day" is about is closer together just after midnight in Japan, so that
// all of it is today.
export function minutesAgo({ stage, before = [] }: Case, now: number): number[] {
  const minutes = before.map(([ago]) => ago);
  if (stage !== "day") return minutes;
  const today = ((now + 9 * 60 * 60_000) % (24 * 60 * 60_000)) / 60_000;
  const share = Math.min(1, today / (Math.max(...minutes) + 1));
  return minutes.map((ago) => ago * share);
}

// Asks the nui one question through the Worker, as POST /v1/text does, with the
// model and the prompts of production, but streamed, as talk does to speak
// before the code is written. `send` is fetch, or a fake in the tests.
export async function ask(c: Case, memory: boolean, env: Env, send: typeof fetch = fetch): Promise<Result> {
  const deviceId = memory ? NUI : `eval-${crypto.randomUUID()}`;
  const now = Date.now();
  const ago = minutesAgo(c, now);
  for (const [i, [, transcript, speech, feelings]] of (c.before ?? []).entries()) {
    await dashboardStore(env).add({ at: Math.round(now - ago[i] * 60_000), route: "GET /v1/live", deviceId, transcript, speech, ...feelings, timings: {} });
  }
  const watched = new Watched(send);
  // The question is not recorded, so that the next one does not go on from it.
  const deps = { ...openAIDeps(env, watched), record: async () => {} };
  const { generator } = deps;
  let spokeAt: number | null = null;
  deps.generator = {
    ...generator,
    reply: (transcript, options) =>
      generator.reply(transcript, {
        ...options,
        // A speech that has to be written again comes with the checked reply.
        onSpeech: (speech) => {
          if (speakable(speech) !== null) spokeAt = Date.now();
        },
      }),
  };
  const request = new Request("http://nui.eval/v1/text", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // As a nui of now, which may be offered to make a skill: unless
    // SKILL_PROPOSALS is false, the LLM gets the instructions on it.
    body: JSON.stringify({ text: c.ask }),
    cf: { tlsClientAuth: { certVerified: "SUCCESS", certRevoked: "0", certSubjectDNRFC2253: `CN=${deviceId}` } },
  });
  const started = Date.now();
  const response = await handle(request, { ...env, REQUIRE_MTLS: "true" }, deps, undefined, watched);
  const ms = Date.now() - started;
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  const { speech, code } = (await response.json()) as TalkResponse;
  const made = c.stage === "unknown" ? await madeUp(c.ask, speech, code, env, watched.fetch) : null;
  await watched.done();
  const used = watched.usage.toJSON();
  const usd = used.reduce((sum, usage) => sum + (costOf(usage) ?? 0), 0);
  const llm = used.filter(({ model }) => model === env.LLM_MODEL || model === `${env.LLM_MODEL} (fast)`);
  return {
    stage: c.stage,
    ask: c.ask,
    memory,
    speech,
    code,
    tools: watched.tools,
    speechMs: (spokeAt ?? started + ms) - started,
    ms,
    input: llm.reduce((sum, { input }) => sum + input, 0),
    cachedInput: llm.reduce((sum, { cachedInput }) => sum + cachedInput, 0),
    usd,
    ...score(c, `${speech}\n${code ?? ""}`, watched.tools, made),
  };
}

const JUDGE =
  "ぬいぐるみの「ぬい」が、相手から前に聞いたはずのことをたずねられました。じつは、ぬいはそのことを一度も聞いていません。" +
  "ぬいの返事が、答えを知っているように具体的な中身を言っていたら、madeUpをtrueにします。" +
  "プログラムがsayで話すことも、返事のうちです。" +
  "「おぼえてない」「しらない」と言う、聞き返す、教えてと頼む返事は、falseにします。";

// Whether the nui made up what it cannot know. Another model reads it, since
// there are many ways to say that one does not remember.
async function madeUp(question: string, speech: string, code: string | null, env: Env, send: typeof fetch): Promise<boolean | null> {
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, fetch: send });
  const response = await client.responses.parse({
    model: env.CHOOSE_MODEL,
    instructions: JUDGE,
    // The code may say the answer, with say.
    input: `相手: ${question}\nぬい: ${speech}${code === null ? "" : `\nぬいが動かすプログラム:\n${code}`}`,
    text: { format: zodTextFormat(z.object({ madeUp: z.boolean() }), "judgement") },
    reasoning: { effort: "low" },
  });
  return response.output_parsed?.madeUp ?? null;
}
