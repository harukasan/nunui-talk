import OpenAI from "openai";
import type { Recorder } from "./dashboard/event";
import { dashboardStore } from "./dashboard/store";
import { type EndDetectorFactory, realtimeEndDetector, type VadOptions } from "./live/end-detector";
import { type Chooser, openAIChooser } from "./llm/choose";
import { type Generator, openAIGenerator, type ReasoningEffort } from "./llm/generator";
import { openAIReader, type Reader } from "./llm/read";
import { checkSyntax, type SyntaxChecker } from "./llm/syntax";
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
  choose: Chooser;
  read: Reader;
  checkSyntax: SyntaxChecker;
  detectEnd: EndDetectorFactory;
  // Keeps what happened for the dashboard.
  record: Recorder;
  // What the request used of each model, counted by the calls above.
  usage: Usage;
}

export function openAIDeps(env: Env): Deps {
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  // Made for each request, as the Worker calls this for each.
  const usage = new Usage();
  const transcribe = openAITranscriber(client, env.STT_MODEL);
  return {
    transcribe,
    transcribeStream:
      env.PCM_STT === "file"
        ? bufferedTranscriber(transcribe)
        : liveTranscriber(env.OPENAI_API_KEY, env.LIVE_STT_MODEL, env.LIVE_STT_DELAY as LiveDelay),
    generator: openAIGenerator(
      client,
      env.LLM_MODEL,
      (env.LLM_REASONING || undefined) as ReasoningEffort | undefined,
      usage,
      env.WEB_SEARCH === "true",
    ),
    choose: openAIChooser(client, env.CHOOSE_MODEL, usage),
    read: openAIReader(client, env.CHOOSE_MODEL, usage),
    checkSyntax,
    detectEnd: realtimeEndDetector(
      env.OPENAI_API_KEY,
      {
        silenceMs: Number(env.LIVE_SILENCE_MS),
        threshold: env.LIVE_VAD_THRESHOLD ? Number(env.LIVE_VAD_THRESHOLD) : null,
        noiseReduction: (env.LIVE_NOISE_REDUCTION || null) as VadOptions["noiseReduction"],
      },
      // gpt-live-transcribe does not work with turn detection.
      env.LIVE_STT === "realtime" ? { model: env.STT_MODEL } : null,
    ),
    record: (event) => dashboardStore(env).add(event),
    usage,
  };
}
