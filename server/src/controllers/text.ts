import { acceptsProposals, deletesSkills } from "../views/confirm";
import { passesSkillArgs } from "../models/skills/args";
import { json, parseJson } from "../http";
import { respond } from "../models/reply/reply";
import { TextRequest } from "../schema";
import { contextFor, forNui, forRecord, ran, recallFor, record, type RouteContext, SentSkillCodingJobNotices } from "./context";

// POST /v1/text: the reply to a text, without the speech recognition.
export async function text(c: RouteContext): Promise<Response> {
  const body = await parseJson(c.request, TextRequest);
  if (body instanceof Response) return body;
  const recall = recallFor(c);
  let searched = false;
  let skillVersion: number | undefined;
  const reply = await respond(body.text, c.deps, {
    deviceId: c.deviceId,
    passesArgs: passesSkillArgs(body),
    proposes: acceptsProposals(body),
    deletes: deletesSkills(body),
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
  console.log({ route: c.route, deviceId: c.deviceId, transcript: body.text, reply: forRecord(reply) });
  record(c, {
    transcript: body.text,
    speech: reply.speech,
    ...ran(reply, skillVersion),
    recalled: recall.used(),
    searched,
  });
  // The response goes out as it is returned.
  new SentSkillCodingJobNotices(c).mark(reply.notices);
  return json(forNui(body.text, reply));
}
