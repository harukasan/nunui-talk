import { json, parseJson } from "../http";
import { checkedReply } from "../llm/checked";
import { FixRequest, type TalkResponse } from "../schema";
import { record, type RouteContext } from "./context";

// POST /v1/fix: the code again, after it failed on the device.
export async function fix(c: RouteContext): Promise<Response> {
  const body = await parseJson(c.request, FixRequest);
  if (body instanceof Response) return body;
  const { generator, checkSyntax } = c.deps;
  const reply = await checkedReply(body.transcript, generator.fix(body), generator, checkSyntax);
  console.log({ route: c.route, deviceId: c.deviceId, error: body.error, reply });
  record(c, { transcript: body.transcript, error: body.error, speech: reply.speech, code: reply.code });
  return json({ transcript: body.transcript, ...reply } satisfies TalkResponse);
}
