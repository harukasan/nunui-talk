import { parseJsonText } from "../http";
import { acceptLiveTurn } from "../live/socket";
import { BUILD_SIGNAL } from "../coding/proposals";
import { BUSY_CODING, NOT_HEARD, notHeard, respond } from "../llm/reply";
import { LiveText, type TalkResponse } from "../schema";
import { contextFor, forNui, liveSocketOptions, ran, recallFor, record, recordStopped, type RouteContext } from "./context";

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
  return acceptLiveTurn(c.request, {
    ...liveSocketOptions(c),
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
          speech: (speech) => send({ partial: true, speech }),
        },
      ),
  });
}

// What a reply to talk tells before the whole reply: that the speech was
// heard, so that the nui stops recording, and the speech before the code.
export interface TalkEvents {
  heard(turn: string): void;
  speech(speech: string): void;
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
  }: { turn: string; handedBack: boolean; recall: ReturnType<typeof recallFor>; runsSkills?: boolean },
  events: TalkEvents,
): Promise<TalkResponse> {
  if (transcript === "") {
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, handedBack });
    record(c, { turn, transcript, speech: NOT_HEARD });
    return notHeard(transcript);
  }
  events.heard(turn);
  if (handedBack && transcript.startsWith(BUILD_SIGNAL)) {
    return startBuild(c, transcript.slice(BUILD_SIGNAL.length), turn);
  }
  record(c, { turn, stage: "heard", transcript, handedBack });
  const context = await contextFor(c);
  let searched = false;
  let skillVersion: number | undefined;
  const asked = Date.now();
  const reply = await respond(transcript, c.deps, {
    deviceId: c.deviceId,
    runsSkills,
    onSpeech: (speech) => {
      c.timings.record("speech", Date.now() - asked);
      events.speech(speech);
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
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, handedBack, reply });
  record(c, {
    turn,
    transcript,
    speech: reply.speech,
    ...ran(reply, skillVersion),
    handedBack,
    recalled: recall.used(),
    searched,
  });
  return forNui(transcript, reply);
}

// What the nui says when it starts making a skill, and when it may not.
export const BUILD_STARTED = "わかった、つくって/みるね。できたら/おしえるね。";
export const BUILD_UNCONFIRMED = "まだ、つくって/いいか/きいて/ないよ。";
export const BUILD_FAILED = "ごめんね、いまわ/つくれ/ないみたい。";

// The signal that the code of the server sends with think after the speaker
// said yes: the job starts if the server heard that yes for this proposal just
// before. The LLM does not see the signal, and its id is not recorded.
async function startBuild(c: RouteContext, proposalId: string, turn: string): Promise<TalkResponse> {
  let speech = BUILD_FAILED;
  let name: string | undefined;
  try {
    const started = await c.deps.codingJobs.start(c.deviceId, proposalId);
    if (started.started) {
      speech = BUILD_STARTED;
      name = started.name;
    } else {
      speech = started.why === "busy" ? BUSY_CODING : BUILD_UNCONFIRMED;
    }
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, proposal: started });
  } catch (e) {
    console.warn({ route: c.route, deviceId: c.deviceId, proposalFailed: String(e) });
  }
  const transcript = name === undefined ? "（わざをつくる合図。つくらなかった）" : `（わざ「${name}」をつくりはじめる合図）`;
  record(c, { turn, transcript, speech, handedBack: true });
  return { transcript: "", speech, skill: null, code: null, seconds: null, stop: false };
}
