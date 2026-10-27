import OpenAI from "openai";
import type { ZodType } from "zod";
import { parseContentType } from "./audio";
import { verifyClientCert } from "./auth";
import { bufferedTranscriber } from "./buffered-stt";
import { checkedReply } from "./checked";
import { AudioTooLarge, type LiveDelay, liveTranscriber, type StreamTranscriber } from "./live-stt";
import { LiveTalk, NOT_HEARD } from "./live-talk";
import { type Generator, openAIGenerator } from "./llm";
import { FixRequest, type NuiReply, type TalkResponse, TextRequest } from "./schema";
import { openAITranscriber, type Transcriber } from "./stt";
import { timedDeps, Timings } from "./timing";
import { checkSyntax, type SyntaxChecker } from "./syntax";
import { type EndDetectorFactory, realtimeEndDetector } from "./vad";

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
    case "GET /v1/live": {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return error(426, "/v1/live takes a WebSocket");
      }
      const rate = Number(new URL(request.url).searchParams.get("rate") ?? 16000);
      if (!(rate > 0)) return error(400, "rate must be a positive number");
      const [client, server] = Object.values(new WebSocketPair());
      server.accept();
      const started = Date.now();
      const talk = new LiveTalk(
        {
          rate,
          maxBytes: Number(env.MAX_AUDIO_BYTES),
          transcribe: deps.transcribe,
          respond: async (transcript, onSpeech) => {
            const asked = Date.now();
            const reply = await respond(transcript, deps, (speech) => {
              timings.record("speech", Date.now() - asked);
              onSpeech(speech);
            });
            return { transcript, ...reply };
          },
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
          if (typeof data === "string") {
            if (data === "end") void talk.end("tap");
          } else {
            talk.audio(new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data));
          }
        });
      });
      server.addEventListener("close", () => talk.abort());
      // The turn goes on after the 101 response.
      ctx?.waitUntil(
        talk.done.then((ended) =>
          console.log({ route, deviceId: auth.deviceId, ended, totalMs: Date.now() - started, ...timings.toJSON() }),
        ),
      );
      return new Response(null, { status: 101, webSocket: client });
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
