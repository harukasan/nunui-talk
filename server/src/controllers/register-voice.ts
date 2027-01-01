import { Registrations } from "../models/speaker-identification/registrations";
import type { HearResponse, StartedBy, TalkResponse } from "../schema";
import { REPEAT_AFTER_ME, REPEAT_SECONDS, repeatCode, SENTENCES } from "../views/speaker-identification";
import { record, type RouteContext } from "./context";

// How the nui registers a voice, once the dashboard began it
// (speaker-identification.ts): the next talk gets a code of the server in
// place of the LLM's, which says sentences for the person to repeat, and what
// it hears is kept as the voice.

// The rate of the PCM that readVoice takes.
export const VOICE_RATE = 16000;

const registrationsOf = (c: RouteContext) => new Registrations(c.env.DB);

// Asked while the speaker talks, so that the reply does not wait. A database
// that fails only leaves the registration out.
const orNot = (c: RouteContext, asked: Promise<boolean>) =>
  asked.catch((e) => {
    console.warn({ route: c.route, registration: e instanceof Error ? e.message : String(e) });
    return false;
  });

// Whether the dashboard registers a person at the nui.
export function registersHere(c: RouteContext): Promise<boolean> {
  return orNot(c, registrationsOf(c).open(c.deviceId));
}

// Whether what the code listens to since `began` repeats a sentence. Another
// code may listen while a registration goes on, such as the question of a
// coding job after the nui gave up: only this one said a sentence just before.
export async function repeatsHere(c: RouteContext, said: string[] | undefined, began: number): Promise<boolean> {
  if (!SENTENCES.includes(said?.at(-1) ?? "")) return false;
  return orNot(c, registrationsOf(c).takes(c.deviceId, began));
}

// The reply to a talk that starts the sentences, or null when the registration
// ended in the meantime.
export async function replyWithSentences(
  c: RouteContext,
  transcript: string,
  turn: string,
  events: { heard(turn: string): void },
  startedBy?: StartedBy,
): Promise<TalkResponse | null> {
  const sofar = await registrationsOf(c).startRepeating(c.deviceId);
  if (sofar === null) return null;
  events.heard(turn);
  const code = repeatCode(sofar);
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, registering: true, ...sofar });
  record(c, { turn, transcript, speech: REPEAT_AFTER_ME, code, startedBy });
  return { transcript, speech: REPEAT_AFTER_ME, skill: null, code, seconds: REPEAT_SECONDS, stop: false };
}

// Keeps the voice of a repeated sentence. One that was not kept is answered as
// not heard, so that the code says the sentence again.
export async function replyToRepeated(
  c: RouteContext,
  transcript: string,
  pcm: Uint8Array,
  rate: number,
  began: number,
): Promise<HearResponse> {
  let kept = false;
  try {
    if (rate !== VOICE_RATE) throw new Error(`the rate is ${rate}, not ${VOICE_RATE}`);
    const start = Date.now();
    const voice = await c.deps.readVoice(pcm);
    const taken = await registrationsOf(c).take(c.deviceId, began, voice);
    kept = taken && voice !== null;
    console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, voice: kept ? "registered" : voice ? "not kept" : "too short", ms: Date.now() - start });
  } catch (e) {
    console.warn({ route: c.route, rpc: c.rpc, voice: e instanceof Error ? e.message : String(e) });
  }
  record(c, { transcript });
  return { transcript: kept ? transcript : "" };
}
