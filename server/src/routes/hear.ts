import { CONFIRM_CHOICES } from "../coding/proposals";
import { parseJsonText } from "../http";
import { acceptLiveTurn } from "../live/socket";
import { heardChoice } from "../llm/choose";
import { heardNumber, heardWord } from "../llm/read";
import { HearRequest, type HearResponse } from "../schema";
import { liveSocketOptions, record, recordSaid, type RouteContext } from "./context";

// GET /v1/hear: what the speaker says, for listen in the code on the device.
// The choices or the mode come in the first text message, and the speech as on /v1/live.
export function hear(c: RouteContext): Response {
  let request: { data: HearRequest } | { error: string } | undefined;
  return acceptLiveTurn(c.request, {
    ...liveSocketOptions(c),
    // Only the first text message, so that the choices cannot change later.
    text: (text, turn) => {
      if (request) return;
      request = parseJsonText(text, HearRequest);
      // The choices help the speech recognition hear short words (ちょき).
      if ("data" in request && request.data.choices) turn.hint(request.data.choices);
      // What the code said before it listened goes before the answer.
      if ("data" in request && request.data.said?.length) recordSaid(c, request.data.said);
    },
    reply: async (transcript) => {
      // The 101 has gone out already, so a bad request comes back as {"error"}.
      if (request && "error" in request) throw new Error(`bad request: ${request.error}`);
      return replyToHear(c, request?.data, transcript);
    },
  });
}

// What was heard, read as the request asks, for GET /v1/hear and the "hear"
// call of ぬいRPC.
export async function replyToHear(c: RouteContext, request: HearRequest | undefined, transcript: string): Promise<HearResponse> {
  const mode = request?.mode;
  if (mode === "number") {
    const number = await heardNumber(transcript, c.deps.read);
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, number });
    record(c, { transcript, choice: number === null ? null : String(number) });
    return { transcript, number };
  }
  if (mode === "word") {
    const word = await heardWord(transcript, c.deps.read, request?.start);
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, word });
    record(c, { transcript, choice: word });
    return { transcript, word };
  }
  const choices = request?.choices;
  if (!choices) {
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript });
    record(c, { transcript });
    return { transcript };
  }
  const choice = transcript === "" ? null : await heardChoice(transcript, choices, c.deps.choose);
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, choices, choice });
  if (choice === CONFIRM_CHOICES[0] && isConfirmQuestion(choices)) await confirmBuild(c);
  record(c, { transcript, choices, choice });
  return { transcript, choice };
}

// Whether listen asked whether the nui may make a skill, as the code of the
// server does (see coding/proposals.ts).
function isConfirmQuestion(choices: string[]): boolean {
  return choices.length === CONFIRM_CHOICES.length && CONFIRM_CHOICES.every((c, i) => choices[i] === c);
}

// The speaker said yes to making the skill that the nui offered last. It is
// kept before the answer goes back, as the code sends its signal right after.
async function confirmBuild(c: RouteContext): Promise<void> {
  try {
    const name = await c.deps.codingJobs.confirm(c.deviceId);
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, buildConfirmed: name });
  } catch (e) {
    console.warn({ route: c.route, deviceId: c.deviceId, proposalFailed: String(e) });
  }
}
