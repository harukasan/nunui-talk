import type { NuiEvent } from "../models/conversation/event";
import type { Feelings } from "../models/conversation/feelings";
import { lastTurns, recentConversation, SKILL_CODING_JOB_ROUTE, SKILL_ENDED_ROUTE, SKILL_STARTED_ROUTE, STOPPED_ROUTE } from "../models/conversation/recall";
import { dashboardStore } from "../models/conversation/store";
import type { Deps, Subrequests } from "../deps";
import { type MemoryQuery, searchMemory } from "../models/memory/search";
import type { Reply } from "../models/reply/reply";
import type { TalkResponse } from "../schema";
import type { SkillRun } from "../models/skills/runs";
import { timedDeps, Timings } from "../timing";

// What every route gets. `deps` records how long its calls take in `timings`.
export interface RouteContext {
  request: Request;
  env: Env;
  deps: Deps;
  timings: Timings;
  ctx?: ExecutionContext;
  // Such as "POST /v1/text", for the logs.
  route: string;
  deviceId: string | null;
  // Makes new Deps, with their own usage, for each call on one connection.
  makeDeps: () => Deps;
  // What the Deps of this invocation have sent out of Cloudflare.
  subrequests: Subrequests;
  // The method of ぬいRPC this context is for, such as "ask".
  rpc?: string;
}

export type Route = (c: RouteContext) => Promise<Response> | Response;

// A context for one call of ぬいRPC, so that the calls on one connection do
// not mix their timings and costs. `route` is the one the call would have
// had before ぬいRPC, since the dashboard tells the events apart by it.
export function callContext(c: RouteContext, route: string, rpc: string): RouteContext {
  const timings = new Timings();
  return { ...c, deps: timedDeps(c.makeDeps(), timings), timings, route, rpc };
}

// Sends what the route heard and did to the dashboard, after the response. A
// dashboard that fails does not fail the route.
export function record(
  c: RouteContext,
  event: Omit<NuiEvent, "at" | "route" | "deviceId" | "timings"> & { route?: string; timings?: Record<string, number> },
): void {
  const recorded = c.deps
    .record({
      deviceId: c.deviceId,
      timings: c.timings.toJSON(),
      usage: c.deps.usage.toJSON(),
      ...event,
      ...(c.rpc ? { rpc: true } : {}),
      at: Date.now(),
      route: event.route ?? c.route,
    })
    .catch((e) => console.warn({ route: c.route, dashboard: e instanceof Error ? e.message : String(e) }));
  c.ctx?.waitUntil(recorded);
}

// Shows on the dashboard that the nui listens to the turn, or no longer does.
// Like record, a dashboard that fails does not fail the call.
export function showListening(c: RouteContext, turn: string, on: boolean): void {
  const shown = c.deps
    .listening(turn, on)
    .catch((e) => console.warn({ route: c.route, dashboard: e instanceof Error ? e.message : String(e) }));
  c.ctx?.waitUntil(shown);
}

// What a reply runs, for its event: its code, or the skill with the version
// that was read last. A reply that offers to make a skill is recorded by the
// skill's name, as in forRecord.
export function ran(reply: Reply, version: number | undefined): Pick<NuiEvent, "code" | "skill" | "skillVersion" | "proposal"> {
  if (reply.proposed !== undefined) return { code: null, proposal: reply.proposed };
  return reply.skill === null ? { code: reply.code } : { code: reply.code, skill: reply.skill, skillVersion: version };
}

// The reply as the logs keep it. The code of a reply that offers to make a
// skill carries the id of the proposal, which no record may keep: the LLM
// reads the records back (see views/confirm.ts). Such a reply keeps the
// skill's name in `proposed` and has no code.
export function forRecord(reply: Reply): Reply {
  return reply.proposed === undefined ? reply : { ...reply, code: null };
}

// The reply as the nui gets it.
export function forNui(transcript: string, { proposed: _, notices: __, ...reply }: Reply): TalkResponse {
  return { transcript, ...reply };
}

// Marks the notices of the nui's jobs that one reply tells sent, once a frame
// or a response that told them went out. The speech that goes out early and
// the whole reply tell the same notices: each is marked once, and one whose
// marking failed is marked again by the next that goes out. A reply does not
// fail for them.
export class SentSkillCodingJobNotices {
  // The marking of each notice: whether it was marked.
  private readonly marks = new Map<string, Promise<boolean>>();

  constructor(private readonly c: RouteContext) {}

  mark(ids: string[]): void {
    const fresh: string[] = [];
    // Those being marked, by the marking that goes on.
    const going = new Map<Promise<boolean>, string[]>();
    for (const id of ids) {
      const marking = this.marks.get(id);
      if (marking === undefined) fresh.push(id);
      else going.set(marking, [...(going.get(marking) ?? []), id]);
    }
    if (fresh.length > 0) this.markAfter(Promise.resolve(false), fresh);
    for (const [marking, again] of going) this.markAfter(marking, again);
  }

  // Marks the ids once `before` ends, unless it marked them.
  private markAfter(before: Promise<boolean>, ids: string[]): void {
    const marked = before.then(
      (done) =>
        done ||
        this.c.deps.skillCodingJobNotices.sent(ids).then(
          () => true,
          (e) => {
            console.warn({ noticesNotMarked: String(e) });
            return false;
          },
        ),
    );
    for (const id of ids) this.marks.set(id, marked);
    this.c.ctx?.waitUntil(marked);
  }
}

// The recent conversation on the device and its long-term memory, for the LLM to
// read when the speaker talks about them. `used` tells whether it did, for the
// dashboard.
export function recallFor(c: RouteContext): {
  recall: () => Promise<string>;
  searchMemory: (query: MemoryQuery) => Promise<string>;
  used: () => boolean;
} {
  let used = false;
  const read = async (what: string, get: () => Promise<string>, failed: string) => {
    used = true;
    try {
      const history = await get();
      console.log({ route: c.route, deviceId: c.deviceId, [what]: history.length });
      return history;
    } catch (e) {
      // Like the dashboard, the record is only help: the nui still replies.
      console.warn({ route: c.route, [what]: e instanceof Error ? e.message : String(e) });
      return failed;
    }
  };
  return {
    recall: () => read("recalled", () => recentConversation(recordsOf(c), c.deviceId), "会話の記録を読めませんでした。"),
    searchMemory: (query) => {
      const notMoved = async () => dashboardStore(c.env).notMoved(c.deviceId);
      return read("memory", () => searchMemory({ db: c.env.DB, notMoved }, c.deviceId, query), "記憶を読めませんでした。");
    },
    used: () => used,
  };
}

// The records of the dashboard as the nui reads them back.
function recordsOf(c: RouteContext) {
  const store = dashboardStore(c.env);
  return {
    recent: (deviceId: string | null, since: number, limit: number) => store.recent(deviceId, since, limit),
  };
}

// The last turns on the device, for the LLM to understand a question that
// goes on from them, or null. A store that fails only leaves them out.
async function contextFor(c: RouteContext): Promise<string | null> {
  try {
    return await lastTurns(recordsOf(c), c.deviceId);
  } catch (e) {
    console.warn({ route: c.route, context: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

// What the LLM is told with what was heard: the last turns, and how the speaker
// feels, which follows from them. The nui still replies without the feelings.
export async function heardIn(c: RouteContext, transcript: string): Promise<{ context: string | null; feelings: Feelings | null }> {
  const context = await contextFor(c);
  const feelings = await c.deps.readFeelings(transcript, context).catch((e) => {
    console.warn({ route: c.route, feelings: e instanceof Error ? e.message : String(e) });
    return null;
  });
  return { context, feelings };
}

// What the code on the device said with say, as the nui's lines.
// A tap stopped the nui in the middle of the turn: what it had not said yet,
// and its code, were dropped.
export function recordStopped(c: RouteContext, turn: string): void {
  console.log({ route: c.route, deviceId: c.deviceId, stopped: turn });
  record(c, { route: STOPPED_ROUTE, transcript: "", turn, timings: {}, usage: [] });
}

// The code on the device started a skill, whose version the page reads by the
// id of its compiled code.
export function recordSkillStarted(c: RouteContext, { name, id }: { name: string; id: string }): void {
  console.log({ route: c.route, deviceId: c.deviceId, skillStarted: name, code: id });
  record(c, { route: SKILL_STARTED_ROUTE, transcript: "", skill: name, skillCodeId: id, timings: {}, usage: [] });
}

// How a skill of the code that ended went on the device.
export function recordSkillEnded(c: RouteContext, { name, id, result, error, ms }: SkillRun): void {
  console.log({ route: c.route, deviceId: c.deviceId, skillEnded: name, code: id, result, ms });
  record(c, {
    route: SKILL_ENDED_ROUTE,
    transcript: "",
    skill: name,
    skillCodeId: id,
    skillResult: result,
    skillMs: ms,
    ...(error === undefined ? {} : { error }),
    timings: {},
    usage: [],
  });
}

// A coding job began to make a skill, whose progress the page reads by its id.
export function recordSkillCodingJob(c: RouteContext, { name, skillCodingJobId }: { name: string; skillCodingJobId: string }): void {
  record(c, { route: SKILL_CODING_JOB_ROUTE, transcript: "", skill: name, skillCodingJobId, timings: {}, usage: [] });
}

export function recordSaid(c: RouteContext, said: string[]): void {
  console.log({ route: c.route, deviceId: c.deviceId, said });
  // Not the request's usage, which its own event has.
  record(c, { route: "code say", transcript: "", said, timings: {}, usage: [] });
}
