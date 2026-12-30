import { NOT_HEARD, notHeard, respond } from "../models/reply/reply";
import { Registrations } from "../models/speaker-identification/registrations";
import type { TalkResponse } from "../schema";
import { contextFor, forNui, forRecord, ran, type recallFor, record, type RouteContext, SentSkillCodingJobNotices } from "./context";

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
  }: {
    turn: string;
    handedBack: boolean;
    recall: ReturnType<typeof recallFor>;
    runsSkills?: boolean;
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

// The rate of the PCM that readVoice takes.
const VOICE_RATE = 16000;

// Keeps the voice in what was said to the nui, which began at `began`, while
// the dashboard registers a person there. The reply does not wait for it, and
// does not fail with it.
export function registerVoice(c: RouteContext, pcm: Uint8Array, rate: number, began: number): void {
  const register = async () => {
    const registrations = new Registrations(c.env.DB);
    if (!(await registrations.takes(c.deviceId, began))) return;
    if (rate !== VOICE_RATE) throw new Error(`the rate is ${rate}, not ${VOICE_RATE}`);
    const start = Date.now();
    const voice = await c.deps.readVoice(pcm);
    const kept = await registrations.take(c.deviceId, began, voice);
    console.log({ route: c.route, deviceId: c.deviceId, voice: voice === null ? "too short" : kept ? "registered" : "not kept", ms: Date.now() - start });
  };
  const registered = register().catch((e) => console.warn({ route: c.route, voice: e instanceof Error ? e.message : String(e) }));
  c.ctx?.waitUntil(registered);
}
