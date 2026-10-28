import { verifyClientCert } from "./auth";
import { type Deps, openAIDeps } from "./deps";
import { error, json, parseJson } from "./http";
import { acceptLiveTurn, type LiveSocketOptions } from "./live/socket";
import { checkedReply } from "./llm/checked";
import { choose } from "./llm/choose";
import {
  FixRequest,
  HearRequest,
  type HearResponse,
  NOT_HEARD,
  type NuiReply,
  type TalkResponse,
  TextRequest,
} from "./schema";
import { parseContentType } from "./stt/audio";
import { AudioTooLarge } from "./stt/streaming";
import { timedDeps, Timings } from "./timing";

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
      return acceptLiveTurn(request, {
        ...liveOptions(env, deps, timings, ctx, route, auth.deviceId),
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
      return acceptLiveTurn(request, {
        ...liveOptions(env, deps, timings, ctx, route, auth.deviceId),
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

// The options that /v1/live and /v1/hear share.
function liveOptions(
  env: Env,
  deps: Deps,
  timings: Timings,
  ctx: ExecutionContext | undefined,
  route: string,
  deviceId: string | null,
): Omit<LiveSocketOptions, "reply"> {
  const started = Date.now();
  return {
    maxBytes: Number(env.MAX_AUDIO_BYTES),
    transcribe: deps.transcribe,
    detectEnd: deps.detectEnd,
    done: (ended) => console.log({ route, deviceId, ended, totalMs: Date.now() - started, ...timings.toJSON() }),
    waitUntil: ctx && ((promise) => ctx.waitUntil(promise)),
  };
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
