import type { ZodType } from "zod";
import { LiveTurn } from "../live/turn";
import { askReply } from "../routes/ask";
import { callContext, recallFor, recordSaid, recordStopped, type RouteContext } from "../routes/context";
import { fixReply } from "../routes/fix";
import { replyToHear } from "../routes/hear";
import { PICORUBY_REVISION } from "../llm/compile";
import { replyToTalk } from "../routes/live";
import { SKILL_RUN_API } from "../skills/calls";
import { SKILL_PROPOSAL_API } from "../skills/proposals";
import {
  AcceptProposalParams,
  AskRequest,
  CodeParams,
  FixRequest,
  HearParams,
  SaidRequest,
  TalkParams,
  ThinkParams,
} from "../schema";
import { RpcError } from "./protocol";
import { RpcAttached, type RpcCall, type RpcMethod } from "./session";

// The methods that the nui sends as notifications, without an id.
export const RPC_NOTIFICATIONS: ReadonlySet<string> = new Set(["said"]);

// The methods of ぬいRPC the nui calls, for one connection. Each call gets its
// own context and is recorded under the route it would have had before
// ぬいRPC, so that the dashboard shows it as before.
export function rpcMethods(c: RouteContext): Record<string, RpcMethod> {
  return {
    ping: async () => {},
    // Speech streamed as PCM, replied to like GET /v1/live.
    talk: method(c, "GET /v1/live", TalkParams, (call, params, rpc) => {
      const incoming = needsStream(rpc);
      if (params.stopped) recordStopped(call, params.stopped);
      const turn = crypto.randomUUID();
      const recall = recallFor(call);
      const runsSkills = keepsSkills(params);
      const proposes = acceptsProposals(params);
      return runTurn(call, rpc, incoming, params.rate, (transcript) =>
        replyToTalk(call, transcript, { turn, handedBack: false, recall, runsSkills, proposes, signal: rpc.signal }, talkEvents(rpc)),
      );
    }),
    // What the code heard and passed on with think, replied to as speech.
    think: method(c, "GET /v1/live", ThinkParams, (call, params, rpc) => {
      if (params.stopped) recordStopped(call, params.stopped);
      const turn = crypto.randomUUID();
      const recall = recallFor(call);
      return runTurn(
        call,
        rpc,
        null,
        16000,
        (transcript) =>
          replyToTalk(
            call,
            transcript,
            {
              turn,
              handedBack: true,
              recall,
              runsSkills: keepsSkills(params),
              proposes: acceptsProposals(params),
              signal: rpc.signal,
            },
            talkEvents(rpc),
          ),
        (liveTurn) => liveTurn.said(params.text),
      );
    }),
    // What the speaker says, for listen, like GET /v1/hear.
    hear: method(c, "GET /v1/hear", HearParams, (call, params, rpc) => {
      const incoming = needsStream(rpc);
      // What the code said before it listened goes before the answer.
      if (params.said?.length) recordSaid(call, params.said);
      return runTurn(
        call,
        rpc,
        incoming,
        params.rate,
        (transcript) => replyToHear(call, params, transcript),
        // The choices help the speech recognition hear short words (ちょき).
        (liveTurn) => {
          if (params.choices) liveTurn.hint(params.choices);
        },
      );
    }),
    ask: method(c, "POST /v1/ask", AskRequest, (call, params) => askReply(call, params)),
    fix: method(c, "POST /v1/fix", FixRequest, (call, params) => fixReply(call, params)),
    // The compiled code (mrb) of one of the nui's skills, like GET /v1/code,
    // attached to the result.
    "code.get": method(c, "GET /v1/code", CodeParams, async (call, params) => {
      const found = await call.deps.skills.code(call.deviceId, params.id);
      if (!found) throw new RpcError("not_found", "no such code");
      return new RpcAttached({ picoruby: found.picoruby }, found.bytes);
    }),
    // The code of the server accepts the proposal to make a skill, after the
    // speaker said yes: the coding job starts.
    "skill.accept_proposal": method(c, "skill.accept_proposal", AcceptProposalParams, async (call, params) => {
      const accepted = await call.deps.skillProposals.accept(call.deviceId, params.id);
      console.log({ rpc: "skill.accept_proposal", deviceId: call.deviceId, accepted });
      return { accepted: accepted.accepted };
    }),
    // A notification: what the code said with say after its last listen.
    said: method(c, "code say", SaidRequest, async (call, params) => recordSaid(call, params.said)),
  };
}

// Whether the nui keeps the skills and runs them with Skill.run: it has the
// device API for it, and runs the PicoRuby that compiles their mrb. The nui
// knows only the short hash that RUBY_DESCRIPTION shows (7 digits or more).
function keepsSkills({ api, pr }: { api?: number; pr?: string }): boolean {
  return (api ?? 1) >= SKILL_RUN_API && pr !== undefined && /^[0-9a-f]{7,40}$/.test(pr) && PICORUBY_REVISION.startsWith(pr);
}

// Whether the nui has Skill.accept_proposal, so that the reply may offer to
// make a skill.
function acceptsProposals({ api }: { api?: number }): boolean {
  return (api ?? 1) >= SKILL_PROPOSAL_API;
}

// A method whose params the schema checks, run in a context of its own.
function method<T>(
  c: RouteContext,
  route: string,
  schema: ZodType<T>,
  run: (call: RouteContext, params: T, rpc: RpcCall) => Promise<object | RpcAttached | void>,
): RpcMethod {
  return async (rpc) => {
    const parsed = schema.safeParse(rpc.params ?? {});
    if (!parsed.success) throw new RpcError("bad_params", parsed.error.message);
    const call = callContext(c, route, rpc.method);
    const started = Date.now();
    try {
      return await run(call, parsed.data, rpc);
    } finally {
      console.log({ rpc: rpc.method, id: rpc.id, deviceId: c.deviceId, totalMs: Date.now() - started, ...call.timings.toJSON() });
    }
  };
}

function needsStream(rpc: RpcCall) {
  if (!rpc.incoming || rpc.incoming.length !== null) {
    throw new RpcError("bad_params", `${rpc.method} takes the audio as "stream": true`);
  }
  return rpc.incoming;
}

// talk.heard and talk.speech, in place of {"heard"} and {"partial"} on /v1/live.
function talkEvents(rpc: RpcCall) {
  return {
    heard: (turn: string) => rpc.notify("talk.heard", { turn }),
    speech: (speech: string) => rpc.notify("talk.speech", { speech }),
  };
}

// Runs one LiveTurn over the call's audio, as /v1/live and /v1/hear do over
// their sockets. When the server hears the end of the speech, it sends
// "cancel", so that the nui stops sending and can show that it is thinking.
function runTurn(
  call: RouteContext,
  rpc: RpcCall,
  incoming: RpcCall["incoming"],
  rate: number,
  reply: (transcript: string) => Promise<object>,
  begin?: (liveTurn: LiveTurn) => void,
): Promise<object> {
  return new Promise((resolve, reject) => {
    const liveTurn = new LiveTurn(
      {
        rate,
        maxBytes: Number(call.env.MAX_AUDIO_BYTES),
        transcribe: call.deps.transcribe,
        // The speech recognition is priced by the minute of audio.
        heard: (seconds) => call.deps.usage.audio(call.env.STT_MODEL, seconds),
        reply,
        send: (message, last) => {
          if (last) resolve(message);
        },
        failed: (message) => reject(new Error(message)),
        // The nui ended it itself with "end" otherwise.
        ended: (reason) => {
          if (reason === "silence" || reason === "max") incoming?.cancel();
        },
      },
      call.deps.detectEnd,
    );
    // The nui went away: nobody waits for the reply.
    rpc.signal.addEventListener("abort", () => {
      liveTurn.abort();
      reject(new Error("the connection closed"));
    });
    void liveTurn.done.then((ended) => console.log({ route: call.route, rpc: rpc.method, deviceId: call.deviceId, ended }));
    begin?.(liveTurn);
    if (incoming) {
      // The audio that came before this is given now.
      incoming.onData = (chunk) => liveTurn.audio(chunk);
      // "tap" or "max" says why the nui ended it, for the logs.
      incoming.onEnd = (why) => void liveTurn.end(why ?? "device");
    }
  });
}
