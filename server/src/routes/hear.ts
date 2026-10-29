import { parseJsonText } from "../http";
import { acceptLiveTurn } from "../live/socket";
import { heardChoice } from "../llm/choose";
import { HearRequest, type HearResponse } from "../schema";
import { liveSocketOptions, record, type RouteContext } from "./context";

// GET /v1/hear: what the speaker says, for listen in the code on the device.
// The choices come in the first text message, and the speech as on /v1/live.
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
    },
    reply: async (transcript) => {
      // The 101 has gone out already, so bad choices come back as {"error"}.
      if (request && "error" in request) throw new Error(`bad choices: ${request.error}`);
      const choices = request?.data.choices;
      if (!choices) {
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
