import { parseJsonText } from "../http";
import { acceptLiveTurn } from "../live/socket";
import { NOT_HEARD, notHeard, respond } from "../llm/reply";
import { LiveText, type TalkResponse } from "../schema";
import { contextFor, forNui, forRecord, liveSocketOptions, ran, recallFor, record, recordStopped, type RouteContext, SentSkillCodingJobNotices } from "./context";

// GET /v1/live: the reply to speech streamed over a WebSocket. {"heard": true}
// comes as soon as the speech has ended, so that the device stops recording and
// can say that it is thinking. The speech goes next as {"partial": true,
// "speech"}, so that the nui speaks while the LLM writes the code, and then the
// whole reply. A text message {"text"} in place of the speech is replied to
// the same way: what the code heard and passed on with think.
//
// "heard" carries the turn's id. When a tap stopped the nui in the middle of a
// turn, the device's next talk gives that id as ?stopped=, so that the LLM
// does not take the turn as said in full and its code as running.
export function live(c: RouteContext): Response {
  // The dashboard shows the turn in stages, as they happen.
  const turn = crypto.randomUUID();
  const stopped = new URL(c.request.url).searchParams.get("stopped");
  if (stopped && stopped.length <= 64) recordStopped(c, stopped);
  let handedBack = false;
  const recall = recallFor(c);
  // Marks the notices of the whole reply sent, once it went out.
  let markSent = () => {};
  return acceptLiveTurn(c.request, {
    ...liveSocketOptions(c),
    sent: (_message, last) => {
      if (last) markSent();
    },
    text: (text, liveTurn) => {
      const parsed = parseJsonText(text, LiveText);
      if ("data" in parsed) {
        handedBack = true;
        liveTurn.said(parsed.data.text);
      } else {
        // The device waits for a reply, so it gets the one for nothing heard.
        console.warn({ route: c.route, badText: parsed.error });
        liveTurn.said("");
      }
    },
    reply: (transcript, send) =>
      replyToTalk(
        c,
        transcript,
        { turn, handedBack, recall },
        {
          heard: (id) => send({ heard: true, turn: id }),
          speech: (speech) => {
            send({ partial: true, speech });
            return true;
          },
          replied: (mark) => {
            markSent = mark;
          },
        },
      ),
  });
}

// What a reply to talk tells before the whole reply: that the speech was
// heard, so that the nui stops recording, and the speech before the code.
// The notices of the nui's jobs that a speech tells are marked sent only
// when it went out: speech returns whether it did, and replied gets what
// marks those of the whole reply, for the one who sends it to call once it
// did. Both mark each notice once (SentSkillCodingJobNotices).
export interface TalkEvents {
  heard(turn: string): void;
  speech(speech: string): boolean;
  replied(markSent: () => void): void;
}

// The reply to what was heard, or what the code passed on with think, for
// GET /v1/live and the "talk" and "think" calls of ぬいRPC.
export async function replyToTalk(
  c: RouteContext,
  transcript: string,
  {
    turn,
    handedBack,
    recall,
    runsSkills = false,
    proposes = false,
  }: {
    turn: string;
    handedBack: boolean;
    recall: ReturnType<typeof recallFor>;
    runsSkills?: boolean;
    proposes?: boolean;
  },
  events: TalkEvents,
): Promise<TalkResponse> {
  if (transcript === "") {
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, handedBack });
    record(c, { turn, transcript, speech: NOT_HEARD });
    return notHeard(transcript);
  }
  events.heard(turn);
  record(c, { turn, stage: "heard", transcript, handedBack });
  const context = await contextFor(c);
  let searched = false;
  let skillVersion: number | undefined;
  const asked = Date.now();
  const told = new SentSkillCodingJobNotices(c);
  const reply = await respond(transcript, c.deps, {
    deviceId: c.deviceId,
    runsSkills,
    proposes,
    onSpeech: (speech, notices) => {
      c.timings.record("speech", Date.now() - asked);
      if (events.speech(speech)) told.mark(notices);
      record(c, { turn, stage: "speech", transcript, speech, handedBack, recalled: recall.used(), searched });
    },
    recall: recall.recall,
    searchMemory: recall.searchMemory,
    context,
    onSearch: () => {
      searched = true;
    },
    onSkill: (version) => {
      skillVersion = version;
    },
  });
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, handedBack, reply: forRecord(reply) });
  record(c, {
    turn,
    transcript,
    speech: reply.speech,
    ...ran(reply, skillVersion),
    handedBack,
    recalled: recall.used(),
    searched,
  });
  events.replied(() => told.mark(reply.notices));
  return forNui(transcript, reply);
}
