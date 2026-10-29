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
      const mode = request?.data.mode;
      if (mode === "number") {
        const number = await heardNumber(transcript, c.deps.read);
        console.log({ route: c.route, deviceId: c.deviceId, transcript, number });
        record(c, { transcript, choice: number === null ? null : String(number) });
        return { transcript, number } satisfies HearResponse;
      }
      if (mode === "word") {
        const word = await heardWord(transcript, c.deps.read, request?.data.start);
        console.log({ route: c.route, deviceId: c.deviceId, transcript, word });
        record(c, { transcript, choice: word });
        return { transcript, word } satisfies HearResponse;
      }
      const choices = request?.data.choices;
      if (!choices) {
        console.log({ route: c.route, deviceId: c.deviceId, transcript });
        record(c, { transcript });
        return { transcript } satisfies HearResponse;
      }
      const choice = transcript === "" ? null : await heardChoice(transcript, choices, c.deps.choose);
      console.log({ route: c.route, deviceId: c.deviceId, transcript, choices, choice });
      record(c, { transcript, choices, choice });
      return { transcript, choice } satisfies HearResponse;
    },
  });
}
