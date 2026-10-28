import { acceptLiveTurn } from "../live/socket";
import { choose } from "../llm/choose";
import { HearRequest, type HearResponse } from "../schema";
import { liveSocketOptions, type RouteContext } from "./context";

// GET /v1/hear: what the speaker says, for listen in the code on the device.
// The choices come in the first text message, and the speech as on /v1/live.
export function hear(c: RouteContext): Response {
  let choices: string[] | undefined;
  return acceptLiveTurn(c.request, {
    ...liveSocketOptions(c),
    text: (text) => {
      const parsed = HearRequest.safeParse(JSON.parse(text));
      if (parsed.success) choices = parsed.data.choices;
      else console.warn({ route: c.route, request: text, error: parsed.error.message });
    },
    reply: async (transcript) => {
      if (!choices) return { transcript } satisfies HearResponse;
      const choice = transcript === "" ? null : await choose(transcript, choices, c.deps.generator);
      console.log({ route: c.route, transcript, choices, choice });
      return { transcript, choice } satisfies HearResponse;
    },
  });
}
