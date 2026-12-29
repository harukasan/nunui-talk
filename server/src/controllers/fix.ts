import { checkedReply } from "../models/reply/checked";
import type { FixRequest, TalkResponse } from "../schema";
import { usesAnswerQuestion } from "../models/skill-coding-job/questions";
import { CONFIRM_FAILED, CONFIRM_SECONDS, usesAcceptProposal, usesSkillDelete } from "../views/confirm";
import { record, type RouteContext } from "./context";

// The code again, after it failed on the device: the "fix" call of ぬいRPC.
export async function fixReply(c: RouteContext, body: FixRequest): Promise<TalkResponse> {
  const reply = usesAcceptProposal(body.code) || usesAnswerQuestion(body.code) || usesSkillDelete(body.code)
    ? // The code of the server that asks to make a skill, about one, or to
      // delete one: the LLM must not see the id in it, and may not call the
      // methods that only the server's code calls. The nui runs only the code
      // of a fixed reply, so the code says
      // that it failed.
      { speech: "", skill: null, code: `say("${CONFIRM_FAILED}")`, seconds: CONFIRM_SECONDS, stop: false }
    : await fixed(c, body);
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, error: body.error, reply });
  record(c, { transcript: body.transcript, error: body.error, speech: reply.speech, code: reply.code });
  return { transcript: body.transcript, ...reply };
}

// The reply of the LLM to the failed code. A fixed code is not the place to
// offer a new skill, or to delete one: only its speech stays.
async function fixed(c: RouteContext, body: FixRequest) {
  const { generator, checkSyntax } = c.deps;
  const { proposal: _, delete_skill: __, ...reply } = await checkedReply(body.transcript, generator.fix(body), generator, checkSyntax);
  return reply;
}
