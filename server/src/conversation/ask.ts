import type { AskRequest, AskResponse } from "../schema";
import { record, type RouteContext } from "./context";

// A short answer in hiragana to a question from the code on the device, such as
// a word for しりとり: the "ask" call of ぬいRPC.
export async function askReply(c: RouteContext, body: AskRequest): Promise<AskResponse> {
  const answer = await c.deps.read.answer(body.question);
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, question: body.question, answer });
  record(c, { transcript: body.question, speech: answer ?? "" });
  return { answer };
}
