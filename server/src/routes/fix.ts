import { json, parseJson } from "../http";
import { checkedReply } from "../llm/checked";
import { FixRequest, type TalkResponse } from "../schema";
import { CONFIRM_FAILED, CONFIRM_SECONDS, usesAcceptProposal } from "../skills/proposals";
import { record, type RouteContext } from "./context";

// POST /v1/fix: the code again, after it failed on the device.
export async function fix(c: RouteContext): Promise<Response> {
  const body = await parseJson(c.request, FixRequest);
  if (body instanceof Response) return body;
  return json(await fixReply(c, body));
}

// The fixed reply, for POST /v1/fix and the "fix" call of ぬいRPC.
export async function fixReply(c: RouteContext, body: FixRequest): Promise<TalkResponse> {
  const reply = usesAcceptProposal(body.code)
    ? // The code of the server that asks to make a skill: the LLM must not see
      // the id of the proposal in it, and may not call Skill.accept_proposal
      // anyway. The nui runs only the code of a fixed reply, so the code says
      // that it failed.
      { speech: "", skill: null, code: `say("${CONFIRM_FAILED}")`, seconds: CONFIRM_SECONDS, stop: false }
    : await fixed(c, body);
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, error: body.error, reply });
  record(c, { transcript: body.transcript, error: body.error, speech: reply.speech, code: reply.code });
  return { transcript: body.transcript, ...reply };
}

// The reply of the LLM to the failed code. A fixed code is not the place to
// offer a new skill: only its speech stays.
async function fixed(c: RouteContext, body: FixRequest) {
  const { generator, checkSyntax } = c.deps;
  const { proposal: _, ...reply } = await checkedReply(body.transcript, generator.fix(body), generator, checkSyntax);
  return reply;
}
