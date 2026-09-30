import OpenAI from "openai";
import type { ZodType } from "zod";
import { verifyClientCert } from "./auth";
import { checkedReply } from "./checked";
import { type Generator, openAIGenerator } from "./llm";
import { FixRequest, type TalkResponse, TextRequest } from "./schema";
import { openAITranscriber, type Transcriber } from "./stt";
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

async function readAudio(request: Request, env: Env): Promise<ArrayBuffer | Response> {
  const type = mediaType(request);
  if (type !== "audio/wav" && type !== "audio/x-wav") {
    return error(415, "content-type must be audio/wav");
  }
  const max = Number(env.MAX_AUDIO_BYTES);
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > max) return error(413, `audio must be at most ${max} bytes`);
  const audio = await request.arrayBuffer();
  if (audio.byteLength > max) return error(413, `audio must be at most ${max} bytes`);
  if (audio.byteLength === 0) return error(400, "audio is empty");
  return audio;
}

export async function handle(request: Request, env: Env, deps: Deps): Promise<Response> {
  const { pathname } = new URL(request.url);
  const route = `${request.method} ${pathname}`;

  if (route === "GET /healthz") return new Response("ok");

  const auth = verifyClientCert(request, env);
  if (!auth.ok) return error(403, "client certificate required");

  switch (route) {
    case "POST /v1/talk": {
      const audio = await readAudio(request, env);
      if (audio instanceof Response) return audio;
      const transcript = await deps.transcribe(audio);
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
