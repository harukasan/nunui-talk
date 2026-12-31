import { NOT_HEARD, notHeard, respond } from "../models/reply/reply";
import type { StartedBy, TalkResponse } from "../schema";
import type { VoiceComparison } from "./compare-voice";
import { forNui, forRecord, heardIn, ran, type recallFor, record, type RouteContext, SentSkillCodingJobNotices } from "./context";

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
// the "talk" and "think" calls of ぬいRPC.
export async function replyToTalk(
  c: RouteContext,
  transcript: string,
  {
    turn,
    handedBack,
    recall,
    runsSkills = false,
    comparison,
    startedBy,
  }: {
    turn: string;
    handedBack: boolean;
    recall: ReturnType<typeof recallFor>;
    runsSkills?: boolean;
    // Whose voice it is. Missing for what the code passed on.
    comparison?: VoiceComparison;
    // What started the talk on the nui.
    startedBy?: StartedBy;
  },
  events: TalkEvents,
): Promise<TalkResponse> {
  if (transcript === "") {
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, transcript, handedBack });
    record(c, { turn, transcript, speech: NOT_HEARD, startedBy });
    return notHeard(transcript);
  }
  events.heard(turn);
  record(c, { turn, stage: "heard", transcript, handedBack, startedBy });
  const [{ context, feelings }, fromOwner] = await Promise.all([heardIn(c, transcript), comparison?.fromOwner() ?? false]);
  let searched = false;
  let skillVersion: number | undefined;
  const asked = Date.now();
  const told = new SentSkillCodingJobNotices(c);
  const reply = await respond(transcript, c.deps, {
    deviceId: c.deviceId,
    runsSkills,
    onSpeech: (speech, notices) => {
      c.timings.record("speech", Date.now() - asked);
      if (events.speech(speech)) told.mark(notices);
      record(c, { turn, stage: "speech", transcript, speech, handedBack, recalled: recall.used(), searched, startedBy });
    },
    recall: recall.recall,
    searchMemory: recall.searchMemory,
    context,
    fromOwner,
    feelings,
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
    ...feelings,
    voiceScores: comparison?.scores,
    ...(fromOwner ? { fromOwner } : {}),
    startedBy,
  });
  events.replied(() => told.mark(reply.notices));
  return forNui(transcript, reply);
}
