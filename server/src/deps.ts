import OpenAI from "openai";
import type { Recorder } from "./models/conversation/event";
import { dashboardStore } from "./models/conversation/store";
import { type SkillCodingJobNotices, storedSkillCodingJobNotices } from "./models/skill-coding-job/notices";
import { answerEvent, type SkillCodingJobQuestions, storedSkillCodingJobQuestions } from "./models/skill-coding-job/questions";
import { type EndDetectorFactory, realtimeEndDetector, vadOptionsFrom } from "./live/end-detector";
import { type Chooser, openAIChooser } from "./clients/openai/choose";
import { type FeelingsReader, openAIFeelingsReader } from "./clients/openai/feelings";
import { type Generator, openAIGenerator, type ReasoningEffort, type ServiceTier } from "./clients/openai/generator";
import { openAIReader, type Reader } from "./clients/openai/read";
import { ResponsesSocket } from "./clients/openai/socket";
import { openAIWebSearcher, type WebSearcher } from "./clients/openai/web-search";
import { speakerIdentificationReader, type VoiceReader } from "./clients/speaker-identification";
import { checkSyntax, type SyntaxChecker } from "./picoruby/syntax";
import { type Skills, storedSkills } from "./models/skills/lookup";
import { type SkillProposals, storedSkillProposals } from "./models/skills/proposal-store";
import { Usage } from "./usage";
import { openAITranscriber, type Transcriber } from "./clients/stt/transcriber";

// What the routes call outside the Worker. Tests pass fakes.
export interface Deps {
  transcribe: Transcriber;
  generator: Generator;
  readFeelings: FeelingsReader;
  // The connection of the generator to OpenAI, for a route that opens it before
  // it needs a reply, and closes it. Shared by all the Deps of one invocation.
  llmSocket?: ResponsesSocket;
  choose: Chooser;
  read: Reader;
  webSearch: WebSearcher;
  checkSyntax: SyntaxChecker;
  detectEnd: EndDetectorFactory;
  // What tells the voice in a speech from others.
  readVoice: VoiceReader;
  // Gets readVoice ready, so that the first one is not slow.
  warmVoice: () => Promise<void>;
  // The skills that a reply can call by name.
  skills: Skills;
  // The skills that the nui offered to make: accepting one starts the coding
  // job that makes it.
  skillProposals: SkillProposals;
  // What the replies tell of the coding jobs that ended.
  skillCodingJobNotices: SkillCodingJobNotices;
  // What the coding agent asks through the nuis.
  skillCodingJobQuestions: SkillCodingJobQuestions;
  // Keeps what happened for the dashboard.
  record: Recorder;
  // Shows on the dashboard that a nui listens to a turn, or no longer does.
  listening: (turn: string, on: boolean) => Promise<void>;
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
  return {
    transcribe: openAITranscriber(client, env.STT_MODEL),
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
    readFeelings: openAIFeelingsReader(client, usage),
    choose: openAIChooser(client, env.CHOOSE_MODEL, usage),
    read: openAIReader(client, env.CHOOSE_MODEL, usage),
    webSearch: openAIWebSearcher(client, env.LLM_MODEL, (env.LLM_REASONING || undefined) as ReasoningEffort | undefined, usage),
    checkSyntax,
    detectEnd: realtimeEndDetector(
      env.OPENAI_API_KEY,
      vadOptionsFrom(env),
      // gpt-live-transcribe does not work with turn detection.
      env.LIVE_STT === "realtime" ? { model: env.STT_MODEL } : null,
      fetcher,
    ),
    ...speakerIdentificationReader(env.SPEAKER_IDENTIFICATION),
    skills: storedSkills(env),
    skillProposals: storedSkillProposals(env.DB, Date.now, async (skillCodingJobId) => {
      await env.SKILL_CODING_JOB_WORKFLOW.create({ id: skillCodingJobId, params: { skillCodingJobId } });
    }),
    skillCodingJobNotices: storedSkillCodingJobNotices(env.DB),
    skillCodingJobQuestions: storedSkillCodingJobQuestions(env.DB, Date.now, async (skillCodingJobId, n) => {
      const workflow = await env.SKILL_CODING_JOB_WORKFLOW.get(skillCodingJobId);
      await workflow.sendEvent({ type: answerEvent(n), payload: {} });
    }),
    record: (event) => dashboardStore(env).add(event),
    listening: (turn, on) => dashboardStore(env).listening(turn, on),
    usage,
  };
}
