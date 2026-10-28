import OpenAI from "openai";
import type { ZodType } from "zod";
import { parseContentType } from "./stt/audio";
import { verifyClientCert } from "./auth";
import { bufferedTranscriber } from "./stt/buffered";
import { checkedReply } from "./llm/checked";
import { AudioTooLarge, type LiveDelay, liveTranscriber, type StreamTranscriber } from "./stt/streaming";
import { choose } from "./llm/choose";
import { LiveTurn, type LiveTurnOptions } from "./live/turn";
import { type Generator, openAIGenerator } from "./llm/generator";
import {
  FixRequest,
  HearRequest,
  type HearResponse,
  NOT_HEARD,
  type NuiReply,
  type TalkResponse,
  TextRequest,
} from "./schema";
import { openAITranscriber, type Transcriber } from "./stt/transcriber";
import { timedDeps, Timings } from "./timing";
import { checkSyntax, type SyntaxChecker } from "./llm/syntax";
import { type EndDetectorFactory, realtimeEndDetector } from "./live/end-detector";

export interface Deps {
  transcribe: Transcriber;
  transcribeStream: StreamTranscriber;
  generator: Generator;
  checkSyntax: SyntaxChecker;
  detectEnd: EndDetectorFactory;
}

function openAIDeps(env: Env): Deps {
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  const transcribe = openAITranscriber(client, env.STT_MODEL);
  return {
    transcribe,
    transcribeStream:
      env.PCM_STT === "file"
        ? bufferedTranscriber(transcribe)
        : liveTranscriber(env.OPENAI_API_KEY, env.LIVE_STT_MODEL, env.LIVE_STT_DELAY as LiveDelay),
    generator: openAIGenerator(client, env.LLM_MODEL),
    checkSyntax,
    detectEnd: realtimeEndDetector(
      env.OPENAI_API_KEY,
      Number(env.LIVE_SILENCE_MS),
      // gpt-live-transcribe does not work with turn detection.
      env.LIVE_STT === "realtime" ? { model: env.STT_MODEL } : null,
    ),
  };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const error = (status: number, message: string) => json({ error: message }, status);

function mediaType(request: Request): string {
  return (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

async function parseJson<T>(request: Request, schema: ZodType<T>): Promise<T | Response> {
  if (mediaType(request) !== "application/json") {
    return error(415, "content-type must be application/json");
  }
  const parsed = schema.safeParse(await request.json().catch(() => undefined));
  return parsed.success ? parsed.data : error(400, parsed.error.message);
}

// A WAV file, such as one sent by tools/talk.sh. The device streams PCM instead.
async function readWav(request: Request, env: Env): Promise<ArrayBuffer | Response> {
  const max = Number(env.MAX_AUDIO_BYTES);
  if (Number(request.headers.get("content-length") ?? 0) > max) {
    return error(413, `audio must be at most ${max} bytes`);
  }
  const audio = await request.arrayBuffer();
  if (audio.byteLength > max) return error(413, `audio must be at most ${max} bytes`);
  if (audio.byteLength === 0) return error(400, "audio is empty");
  return audio;
}

// Returns the transcript, or a Response for a bad request.
async function transcribe(
  request: Request,
  env: Env,
  deps: Deps,
  timings: Timings,
): Promise<string | Response> {
  const { type, params } = parseContentType(request.headers.get("content-type"));
  if (type === "audio/pcm") {
    // 16-bit little-endian mono PCM, streamed by the device while recording.
    const rate = Number(params.rate ?? 16000);
    if (!(rate > 0) || Number(params.channels ?? 1) !== 1) {
      return error(400, "audio/pcm must be mono with a valid rate");
    }
    if (!request.body) return error(400, "audio is empty");
    try {
      return await deps.transcribeStream(request.body, rate, Number(env.MAX_AUDIO_BYTES), timings);
    } catch (e) {
      if (e instanceof AudioTooLarge) return error(413, e.message);
      throw e;
    }
  }
  if (type === "audio/wav" || type === "audio/x-wav") {
    const audio = await timings.measure("upload", () => readWav(request, env));
    if (audio instanceof Response) return audio;
    return deps.transcribe(audio);
  }
  return error(415, "content-type must be audio/wav or audio/pcm; rate=<Hz>; channels=1");
}

// The reply to what was heard, with code that compiles. onSpeech gets the speech
// before the code is written.
function respond(transcript: string, deps: Deps, onSpeech?: (speech: string) => void): Promise<NuiReply> {
  return checkedReply(transcript, deps.generator.reply(transcript, onSpeech), deps.generator, deps.checkSyntax);
}

export async function handle(request: Request, env: Env, deps: Deps, ctx?: ExecutionContext): Promise<Response> {
  const timings = new Timings();
  const start = Date.now();
  const response = await route(request, env, timedDeps(deps, timings), timings, ctx);
  const header = timings.header();
  if (header) {
    response.headers.set("server-timing", header);
    console.log({ path: new URL(request.url).pathname, totalMs: Date.now() - start, ...timings.toJSON() });
  }
  return response;
}

async function route(
  request: Request,
  env: Env,
  deps: Deps,
  timings: Timings,
  ctx?: ExecutionContext,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const route = `${request.method} ${pathname}`;

  if (route === "GET /healthz") return new Response("ok");

  const auth = verifyClientCert(request, env);
  if (!auth.ok) return error(403, "client certificate required");

  switch (route) {
    case "POST /v1/talk": {
      const result = await transcribe(request, env, deps, timings);
      if (result instanceof Response) return result;
      const transcript = result.trim();
      if (transcript === "") {
        // Nothing was heard, e.g. the button was released right away.
        return json({ transcript, speech: NOT_HEARD, code: null, seconds: null, stop: false } satisfies TalkResponse);
      }
      const reply = await respond(transcript, deps);
      console.log({ route, deviceId: auth.deviceId, transcript, reply });
      return json({ transcript, ...reply } satisfies TalkResponse);
    }
    case "GET /v1/live":
      return liveTurn(request, env, deps, timings, ctx, route, auth.deviceId, {
        reply: async (transcript, send) => {
          if (transcript === "") {
            return { transcript, speech: NOT_HEARD, code: null, seconds: null, stop: false } satisfies TalkResponse;
          }
          // The speech goes first, so that the nui speaks while the LLM writes the code.
          const asked = Date.now();
          const reply = await respond(transcript, deps, (speech) => {
            timings.record("speech", Date.now() - asked);
            send(JSON.stringify({ partial: true, speech }));
          });
          return { transcript, ...reply } satisfies TalkResponse;
        },
      });
    case "GET /v1/hear": {
      // Code on the device asks what the speaker says, with the choices in the
      // first text message.
      let choices: string[] | undefined;
      return liveTurn(request, env, deps, timings, ctx, route, auth.deviceId, {
        text: (text) => {
          const parsed = HearRequest.safeParse(JSON.parse(text));
          if (parsed.success) choices = parsed.data.choices;
          else console.warn({ route, request: text, error: parsed.error.message });
        },
        reply: async (transcript) => {
          if (!choices) return { transcript } satisfies HearResponse;
          const choice = transcript === "" ? null : await choose(transcript, choices, deps.generator);
          console.log({ route, transcript, choices, choice });
          return { transcript, choice } satisfies HearResponse;
        },
      });
    }
    case "POST /v1/text": {
      const body = await parseJson(request, TextRequest);
      if (body instanceof Response) return body;
      const reply = await checkedReply(
        body.text,
        deps.generator.reply(body.text),
        deps.generator,
        deps.checkSyntax,
      );
      console.log({ route, deviceId: auth.deviceId, transcript: body.text, reply });
      return json({ transcript: body.text, ...reply } satisfies TalkResponse);
    }
    case "POST /v1/fix": {
      const body = await parseJson(request, FixRequest);
      if (body instanceof Response) return body;
      const reply = await checkedReply(
        body.transcript,
        deps.generator.fix(body),
        deps.generator,
        deps.checkSyntax,
      );
      console.log({ route, deviceId: auth.deviceId, error: body.error, reply });
      return json({ transcript: body.transcript, ...reply } satisfies TalkResponse);
    }
  }
  return error(404, "not found");
}

// Runs a LiveTurn over a WebSocket. The device sends PCM as binary messages and
// "end" when it ends the speech; `text` gets the other text messages.
function liveTurn(
  request: Request,
  env: Env,
  deps: Deps,
  timings: Timings,
  ctx: ExecutionContext | undefined,
  route: string,
  deviceId: string | null,
  turn: Pick<LiveTurnOptions, "reply"> & { text?: (text: string) => void },
): Response {
  const { pathname, searchParams } = new URL(request.url);
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return error(426, `${pathname} takes a WebSocket`);
  }
  const rate = Number(searchParams.get("rate") ?? 16000);
  if (!(rate > 0)) return error(400, "rate must be a positive number");
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  const started = Date.now();
  const live = new LiveTurn(
    {
      rate,
      maxBytes: Number(env.MAX_AUDIO_BYTES),
      transcribe: deps.transcribe,
      reply: turn.reply,
      send: (message, last) => {
        server.send(message);
        if (last) server.close(1000, "replied");
      },
    },
    deps.detectEnd,
  );
  // Binary messages may come as a Blob, which is read asynchronously, so
  // keep the order: "end" must not overtake the audio before it.
  let received = Promise.resolve();
  server.addEventListener("message", (event) => {
    const data = event.data as string | ArrayBuffer | Blob;
    received = received.then(async () => {
      if (typeof data !== "string") {
        live.audio(new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data));
      } else if (data === "end") {
        void live.end("tap");
      } else {
        turn.text?.(data);
      }
    }).catch((e) => console.warn({ route, message: e instanceof Error ? e.message : String(e) }));
  });
  server.addEventListener("close", () => live.abort());
  // The turn goes on after the 101 response.
  ctx?.waitUntil(
    live.done.then((ended) =>
      console.log({ route, deviceId, ended, totalMs: Date.now() - started, ...timings.toJSON() }),
    ),
  );
  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, openAIDeps(env), ctx);
    } catch (e) {
      console.error(e);
      return error(502, e instanceof Error ? e.message : String(e));
    }
  },
} satisfies ExportedHandler<Env>;
