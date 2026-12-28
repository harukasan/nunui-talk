import { json, parseJson } from "../http";
import { checkedReply } from "../llm/checked";
import { FixRequest, type TalkResponse } from "../schema";
import { record, type RouteContext } from "./context";

// POST /v1/fix: the code again, after it failed on the device.
export async function fix(c: RouteContext): Promise<Response> {
  const body = await parseJson(c.request, FixRequest);
  if (body instanceof Response) return body;
  return json(await fixReply(c, body));
}

// The fixed reply, for POST /v1/fix and the "fix" call of ぬいRPC.
export async function fixReply(c: RouteContext, body: FixRequest): Promise<TalkResponse> {
  const { generator, checkSyntax } = c.deps;
  // A fixed code is not the place to offer a new skill: only its speech stays.
  const { proposal: _, ...reply } = await checkedReply(body.transcript, generator.fix(body), generator, checkSyntax);
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, error: body.error, reply });
  record(c, { transcript: body.transcript, error: body.error, speech: reply.speech, code: reply.code });
  return { transcript: body.transcript, ...reply };
}
