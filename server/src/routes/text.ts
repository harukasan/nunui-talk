import { json, parseJson } from "../http";
import { respond } from "../llm/reply";
import { type TalkResponse, TextRequest } from "../schema";
import { record, type RouteContext } from "./context";

// POST /v1/text: the reply to a text, without the speech recognition.
export async function text(c: RouteContext): Promise<Response> {
  const body = await parseJson(c.request, TextRequest);
  if (body instanceof Response) return body;
  const reply = await respond(body.text, c.deps);
  console.log({ route: c.route, deviceId: c.deviceId, transcript: body.text, reply });
  record(c, { transcript: body.text, speech: reply.speech, code: reply.code });
  return json({ transcript: body.text, ...reply } satisfies TalkResponse);
}
