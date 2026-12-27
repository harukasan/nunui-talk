import { json, parseJson } from "../http";
import { respond } from "../llm/reply";
import { type TalkResponse, TextRequest } from "../schema";
import { contextFor, ranSkill, recallFor, record, type RouteContext } from "./context";

// POST /v1/text: the reply to a text, without the speech recognition.
export async function text(c: RouteContext): Promise<Response> {
  const body = await parseJson(c.request, TextRequest);
  if (body instanceof Response) return body;
  const recall = recallFor(c);
  let searched = false;
  let skillVersion: number | undefined;
  const reply = await respond(body.text, c.deps, {
    deviceId: c.deviceId,
    recall: recall.recall,
    searchMemory: recall.searchMemory,
    context: await contextFor(c),
    onSearch: () => {
      searched = true;
    },
    onSkill: (version) => {
      skillVersion = version;
    },
  });
  console.log({ route: c.route, deviceId: c.deviceId, transcript: body.text, reply });
  record(c, {
    transcript: body.text,
    speech: reply.speech,
    code: reply.code,
    ...ranSkill(reply, skillVersion),
    recalled: recall.used(),
    searched,
  });
  return json({ transcript: body.text, ...reply } satisfies TalkResponse);
}
