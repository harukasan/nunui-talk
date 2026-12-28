import OpenAI from "openai";
import type { Recorder } from "./dashboard/event";
import { dashboardStore } from "./dashboard/store";
import { type SkillCodingJobNotices, storedSkillCodingJobNotices } from "./skills/coding/notices";
import { type EndDetectorFactory, realtimeEndDetector, vadOptionsFrom } from "./live/end-detector";
import { type Chooser, openAIChooser } from "./llm/choose";
import { type Generator, openAIGenerator, type ReasoningEffort, type ServiceTier } from "./llm/generator";
import { openAIReader, type Reader } from "./llm/read";
import { ResponsesSocket } from "./llm/socket";
import { checkSyntax, type SyntaxChecker } from "./llm/syntax";
import { type Skills, storedSkills } from "./skills/lookup";
import { type SkillProposals, storedSkillProposals } from "./skills/proposals";
import { bufferedTranscriber } from "./stt/buffered";
import type { LiveDelay } from "./stt/realtime";
import { liveTranscriber } from "./stt/streaming";
import { Usage } from "./usage";
import { openAITranscriber, type StreamTranscriber, type Transcriber } from "./stt/transcriber";

// What the routes call outside the Worker. Tests pass fakes.
export interface Deps {
  transcribe: Transcriber;
  transcribeStream: StreamTranscriber;
  generator: Generator;
  // The connection of the generator to OpenAI, for a route that opens it before
  // it needs a reply, and closes it. Shared by all the Deps of one invocation.
  llmSocket?: ResponsesSocket;
  choose: Chooser;
  read: Reader;
  checkSyntax: SyntaxChecker;
  detectEnd: EndDetectorFactory;
  // The skills that a reply can call by name.
  skills: Skills;
  // The skills that the nui offered to make: accepting one starts the coding
  // job that makes it.
  skillProposals: SkillProposals;
  // What the replies tell of the coding jobs that ended.
  skillCodingJobNotices: SkillCodingJobNotices;
  // Keeps what happened for the dashboard.
  record: Recorder;
  // What the request used of each model, counted by the calls above.
  usage: Usage;
}

// Counts the requests that go out of Cloudflare. A Worker may make only so
// many in one invocation (50 on Workers Free), and all the calls on one
// ぬいRPC connection run in the invocation that accepted the WebSocket.
export class Subrequests {
  count = 0;
  readonly fetch: typeof fetch = (input, init) => {
    this.count += 1;
    return fetch(input, init);
  };
}

export function llmSocketFor(env: Env, subrequests: Subrequests): ResponsesSocket | undefined {
  return env.LLM_WEBSOCKET === "true" ? new ResponsesSocket(env.OPENAI_API_KEY, subrequests.fetch) : undefined;
}

export function openAIDeps(env: Env, subrequests: Subrequests = new Subrequests(), llmSocket?: ResponsesSocket): Deps {
  const fetcher = subrequests.fetch;
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, fetch: fetcher });
  // Made for each request, as the Worker calls this for each.
  const usage = new Usage();
  const transcribe = openAITranscriber(client, env.STT_MODEL);
  return {
    transcribe,
    transcribeStream:
      env.PCM_STT === "file"
        ? bufferedTranscriber(transcribe)
        : liveTranscriber(env.OPENAI_API_KEY, env.LIVE_STT_MODEL, env.LIVE_STT_DELAY as LiveDelay, fetcher),
    generator: openAIGenerator(
      client,
      env.LLM_MODEL,
      (env.LLM_REASONING || undefined) as ReasoningEffort | undefined,
      usage,
      env.WEB_SEARCH === "true",
      env.SKILL_PROPOSALS === "true",
      (env.LLM_SERVICE_TIER || undefined) as ServiceTier | undefined,
      llmSocket,
    ),
    llmSocket,
    choose: openAIChooser(client, env.CHOOSE_MODEL, usage),
    read: openAIReader(client, env.CHOOSE_MODEL, usage),
    checkSyntax,
    detectEnd: realtimeEndDetector(
      env.OPENAI_API_KEY,
      vadOptionsFrom(env),
      // gpt-live-transcribe does not work with turn detection.
      env.LIVE_STT === "realtime" ? { model: env.STT_MODEL } : null,
      fetcher,
    ),
    skills: storedSkills(env),
    skillProposals: storedSkillProposals(env.DB, Date.now, async (skillCodingJobId) => {
      await env.SKILL_CODING_JOB_WORKFLOW.create({ id: skillCodingJobId, params: { skillCodingJobId } });
    }),
    skillCodingJobNotices: storedSkillCodingJobNotices(env.DB),
    record: (event) => dashboardStore(env).add(event),
    usage,
  };
}
