import { heardChoice } from "../clients/openai/choose";
import { heardNumber, heardWord } from "../clients/openai/read";
import type { HearRequest, HearResponse } from "../schema";
import { record, type RouteContext } from "./context";

// What was heard, read as the request asks, for listen in the code on the
// device: the "hear" call of ぬいRPC.
export async function replyToHear(c: RouteContext, request: HearRequest, transcript: string): Promise<HearResponse> {
  const mode = request.mode;
  if (mode === "number") {
    const number = await heardNumber(transcript, c.deps.read);
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, number });
    record(c, { transcript, choice: number === null ? null : String(number) });
    return { transcript, number };
  }
  if (mode === "word") {
    const word = await heardWord(transcript, c.deps.read, request.start);
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, word });
    record(c, { transcript, choice: word });
    return { transcript, word };
  }
  const choices = request.choices;
  if (!choices) {
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript });
    record(c, { transcript });
    return { transcript };
  }
  const choice = transcript === "" ? null : await heardChoice(transcript, choices, c.deps.choose);
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, choices, choice });
  record(c, { transcript, choices, choice });
  return { transcript, choice };
}
