import { json, parseJson } from "../http";
import { type AskResponse, AskRequest } from "../schema";
import { record, type RouteContext } from "./context";

// POST /v1/ask: a short answer in hiragana to a question from the code on the
// device, such as a word for しりとり.
export async function ask(c: RouteContext): Promise<Response> {
  const body = await parseJson(c.request, AskRequest);
  if (body instanceof Response) return body;
  return json(await askReply(c, body));
}

// The answer, for POST /v1/ask and the "ask" call of ぬいRPC.
export async function askReply(c: RouteContext, body: AskRequest): Promise<AskResponse> {
  const answer = await c.deps.read.answer(body.question);
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, question: body.question, answer });
  record(c, { transcript: body.question, speech: answer ?? "" });
  return { answer };
}
