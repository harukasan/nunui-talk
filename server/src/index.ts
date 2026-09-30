import OpenAI from "openai";
import type { ZodType } from "zod";
import { parseContentType, pcmToWav } from "./audio";
import { verifyClientCert } from "./auth";
import { checkedReply } from "./checked";
import { type Generator, openAIGenerator } from "./llm";
import { FixRequest, type TalkResponse, TextRequest } from "./schema";
import { openAITranscriber, type Transcriber } from "./stt";
import { timedDeps, Timings } from "./timing";
import { checkSyntax, type SyntaxChecker } from "./syntax";

export interface Deps {
  transcribe: Transcriber;
  generator: Generator;
  checkSyntax: SyntaxChecker;
}

function openAIDeps(env: Env): Deps {
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  return {
    transcribe: openAITranscriber(client, env.STT_MODEL),
    generator: openAIGenerator(client, env.LLM_MODEL),
    checkSyntax,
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

const AUDIO_TYPES = "audio/wav or audio/pcm; rate=<Hz>; channels=<n>";

// Accepts WAV, or raw 16-bit little-endian PCM that the device streams while recording.
async function readAudio(request: Request, env: Env): Promise<ArrayBuffer | Response> {
  const { type, params } = parseContentType(request.headers.get("content-type"));
  const isWav = type === "audio/wav" || type === "audio/x-wav";
  const rate = Number(params.rate ?? 16000);
  const channels = Number(params.channels ?? 1);
  if (type === "audio/pcm") {
    if (!(rate > 0 && channels > 0)) return error(400, "invalid rate or channels");
  } else if (!isWav) {
    return error(415, `content-type must be ${AUDIO_TYPES}`);
  }

  // The body may be chunked without Content-Length, so count the bytes while reading.
  const max = Number(env.MAX_AUDIO_BYTES);
  const tooLarge = () => error(413, `audio must be at most ${max} bytes`);
  if (Number(request.headers.get("content-length") ?? 0) > max) return tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > max) return tooLarge();
      chunks.push(chunk);
    }
  }
  if (size === 0) return error(400, "audio is empty");
  const audio = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return isWav ? audio.buffer : pcmToWav(audio.buffer, rate, channels);
}

export async function handle(request: Request, env: Env, deps: Deps): Promise<Response> {
  const timings = new Timings();
  const start = Date.now();
  const response = await route(request, env, timedDeps(deps, timings), timings);
  const header = timings.header();
  if (header) {
    response.headers.set("server-timing", header);
    console.log({ path: new URL(request.url).pathname, totalMs: Date.now() - start, ...timings.toJSON() });
  }
  return response;
}

async function route(request: Request, env: Env, deps: Deps, timings: Timings): Promise<Response> {
  const { pathname } = new URL(request.url);
  const route = `${request.method} ${pathname}`;

  if (route === "GET /healthz") return new Response("ok");

  const auth = verifyClientCert(request, env);
  if (!auth.ok) return error(403, "client certificate required");

  switch (route) {
    case "POST /v1/talk": {
      // The device streams while recording, so this includes the time spent talking.
      const audio = await timings.measure("upload", () => readAudio(request, env));
      if (audio instanceof Response) return audio;
      const transcript = (await deps.transcribe(audio)).trim();
      if (transcript === "") {
        // Nothing was heard, e.g. the button was released right away.
        return json({ transcript, speech: "ごめんね、よく聞こえなかったよ。", code: null } satisfies TalkResponse);
      }
      const reply = await checkedReply(
        transcript,
        deps.generator.reply(transcript),
        deps.generator,
        deps.checkSyntax,
      );
      console.log({ route, deviceId: auth.deviceId, transcript, reply });
      return json({ transcript, ...reply } satisfies TalkResponse);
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
  async fetch(request, env) {
    try {
      return await handle(request, env, openAIDeps(env));
    } catch (e) {
      console.error(e);
      return error(502, e instanceof Error ? e.message : String(e));
    }
  },
} satisfies ExportedHandler<Env>;
