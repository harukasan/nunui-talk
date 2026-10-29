import { acceptLiveTurn } from "../live/socket";
import { NOT_HEARD, notHeard, respond } from "../llm/reply";
import type { TalkResponse } from "../schema";
import { liveSocketOptions, record, type RouteContext } from "./context";

// GET /v1/live: the reply to speech streamed over a WebSocket. {"heard": true}
// comes as soon as the speech has ended, so that the device stops recording and
// can say that it is thinking. The speech goes next as {"partial": true,
// "speech"}, so that the nui speaks while the LLM writes the code, and then the
// whole reply.
export function live(c: RouteContext): Response {
  return acceptLiveTurn(c.request, {
    ...liveSocketOptions(c),
    reply: async (transcript, send) => {
      if (transcript === "") {
        record(c, { transcript, speech: NOT_HEARD });
        return notHeard(transcript);
      }
      send(JSON.stringify({ heard: true }));
      const asked = Date.now();
      const reply = await respond(transcript, c.deps, (speech) => {
        c.timings.record("speech", Date.now() - asked);
        send(JSON.stringify({ partial: true, speech }));
      });
      record(c, { transcript, speech: reply.speech, code: reply.code });
      return { transcript, ...reply } satisfies TalkResponse;
    },
  });
}
