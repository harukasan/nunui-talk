import { error, json } from "../http";
import { NOT_HEARD, notHeard, respond } from "../llm/reply";
import { parseContentType } from "../stt/audio";
import { AudioTooLarge } from "../stt/transcriber";
import { contextFor, forNui, forRecord, ran, recallFor, record, type RouteContext, SentSkillCodingJobNotices } from "./context";

// POST /v1/talk: the reply to a recording, sent as a WAV file or streamed as PCM.
export async function talk(c: RouteContext): Promise<Response> {
  const result = await transcribe(c);
  if (result instanceof Response) return result;
  const transcript = result.trim();
  // Nothing was heard, e.g. the head was tapped twice right away.
  if (transcript === "") {
    record(c, { transcript, speech: NOT_HEARD });
    return json(notHeard(transcript));
  }
  const recall = recallFor(c);
  let skillVersion: number | undefined;
  const reply = await respond(transcript, c.deps, {
    deviceId: c.deviceId,
    recall: recall.recall,
    searchMemory: recall.searchMemory,
    context: await contextFor(c),
    onSkill: (version) => {
      skillVersion = version;
    },
  });
  console.log({ route: c.route, deviceId: c.deviceId, transcript, reply: forRecord(reply) });
  record(c, { transcript, speech: reply.speech, ...ran(reply, skillVersion), recalled: recall.used() });
  // The response goes out as it is returned.
  new SentSkillCodingJobNotices(c).mark(reply.notices);
  return json(forNui(transcript, reply));
}

// Returns the transcript, or a Response for a bad request.
async function transcribe({ request, env, deps, timings }: RouteContext): Promise<string | Response> {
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
