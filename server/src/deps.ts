import OpenAI from "openai";
import type { Recorder } from "./models/conversation/event";
import { dashboardStore } from "./models/conversation/store";
import { Nui } from "./models/nui";
import type { SkillCodingJobNotice } from "./models/skill-coding-job/notices";
import { answerEvent } from "./models/skill-coding-job/questions";
import type { OpenSkillCodingJob, SkillCodingJobQuestion } from "./models/skill-coding-job/values";
import type { SkillCodingJobRunner } from "./models/stores";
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
import type { AcceptResult, CheckResult, ProposeResult } from "./models/skills/nui-proposals";
import type { SkillProposal } from "./models/skills/proposal";
import { Usage } from "./usage";
import { openAITranscriber, type Transcriber } from "./clients/stt/transcriber";

// What the nuis offered to make, as the routes call it, until these get Nui
// itself. The same goes for the two below.
export interface SkillProposals {
  propose(nuiId: string | null, proposal: SkillProposal): Promise<ProposeResult>;
  accept(nuiId: string | null, proposalId: string): Promise<AcceptResult>;
  check(nuiId: string | null, proposalId: string): Promise<CheckResult>;
}

export interface SkillCodingJobNotices {
  unread(nuiId: string | null): Promise<SkillCodingJobNotice[]>;
  sent(ids: string[]): Promise<void>;
  open(nuiId: string | null): Promise<OpenSkillCodingJob | null>;
}

export interface SkillCodingJobQuestions {
  next(nuiId: string | null): Promise<{ name: string; question: SkillCodingJobQuestion } | null>;
  asked(id: string): Promise<void>;
  answer(nuiId: string | null, id: string, answer: string | null): Promise<boolean>;
}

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

// The Workflow that runs the coding jobs.
function workflowRunner(env: Env): SkillCodingJobRunner {
  return {
    async start(skillCodingJobId) {
      await env.SKILL_CODING_JOB_WORKFLOW.create({ id: skillCodingJobId, params: { skillCodingJobId } });
    },
    async answered(skillCodingJobId, n) {
      const workflow = await env.SKILL_CODING_JOB_WORKFLOW.get(skillCodingJobId);
      await workflow.sendEvent({ type: answerEvent(n), payload: {} });
    },
  };
}

export function openAIDeps(env: Env, subrequests: Subrequests = new Subrequests(), llmSocket?: ResponsesSocket): Deps {
  const fetcher = subrequests.fetch;
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, fetch: fetcher });
  // Made for each request, as the Worker calls this for each.
  const usage = new Usage();
  const stores = { db: env.DB, now: Date.now, runner: workflowRunner(env) };
  const nui = (id: string | null) => new Nui(id, stores);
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
    skillProposals: {
      propose: (nuiId, proposal) => nui(nuiId).proposals.propose(proposal),
      accept: (nuiId, proposalId) => nui(nuiId).proposals.accept(proposalId),
      check: (nuiId, proposalId) => nui(nuiId).proposals.check(proposalId),
    },
    skillCodingJobNotices: {
      unread: (nuiId) => nui(nuiId).codingJobs.unreadNotices(),
      // The ids are enough to find the notices and the questions.
      sent: (ids) => nui(null).codingJobs.markSent(ids),
      open: (nuiId) => nui(nuiId).codingJobs.open(),
    },
    skillCodingJobQuestions: {
      next: (nuiId) => nui(nuiId).codingJobs.questionToAsk(),
      asked: (id) => nui(null).codingJobs.markAsked(id),
      answer: (nuiId, id, answer) => nui(nuiId).codingJobs.answer(id, answer),
    },
    record: (event) => dashboardStore(env).add(event),
    listening: (turn, on) => dashboardStore(env).listening(turn, on),
    usage,
  };
}
