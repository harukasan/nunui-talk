import type { ZodType } from "zod";
import { normalizeCodeKana } from "../aquestalk/code";
import { joined, LiveTurn, type LiveTurnOptions } from "../live/turn";
import { askReply } from "./ask";
import {
  callContext,
  recallFor,
  recordSaid,
  recordSkillCodingJob,
  recordSkillEnded,
  recordSkillStarted,
  recordStopped,
  type RouteContext,
  SentSkillCodingJobNotices,
  showListening,
} from "./context";
import { fixReply } from "./fix";
import { replyToHear } from "./hear";
import { PICORUBY_REVISION } from "../picoruby/compile";
import { WEB_SEARCH_ROUTE } from "../models/conversation/recall";
import { fitting, textOf } from "../models/reply/reply";
import { VoiceComparison } from "./compare-voice";
import { registersHere, repeatsHere, replyToRepeated, replyWithSentences } from "./register-voice";
import { webSearchReply } from "./web-search";
import { ignoreTalk, NO_WORDS_SECONDS, replyToTalk, type TalkEvents } from "./talk";
import { QUESTION_SECONDS, questionCode } from "../models/skill-coding-job/questions";
import { checkedProposalSpeech } from "../views/confirm";
import type { AcceptResult } from "../models/skills/proposal-store";
import {
  AcceptProposalParams,
  AnswerQuestionParams,
  AskRequest,
  CodeParams,
  DeleteSkillParams,
  FixRequest,
  HearParams,
  NoParams,
  SaidRequest,
  SkillEndedParams,
  SkillStartedParams,
  TalkParams,
  ThinkParams,
  WebSearchRequest,
} from "../schema";
import { RpcError } from "../rpc/protocol";
import { RpcAttached, type RpcCall, type RpcMethod } from "../rpc/session";

// The methods that the nui sends as notifications, without an id.
export const RPC_NOTIFICATIONS: ReadonlySet<string> = new Set(["said", "skill.started", "skill.ended"]);

// The methods of ぬいRPC the nui calls, for one connection. Each call gets its
// own context and is recorded under the route that it had before ぬいRPC,
// which the stored events have and the readers of them tell them apart by.
export function rpcMethods(c: RouteContext): Record<string, RpcMethod> {
  return {
    ping: async () => {},
    // Speech streamed as PCM.
    talk: method(c, "GET /v1/live", TalkParams, (call, params, rpc) => {
      const incoming = needsStream(rpc);
      console.log({ route: call.route, rpc: rpc.method, deviceId: call.deviceId, startedBy: params.started_by });
      // Connected while the speaker talks, so that the reply does not wait.
      void call.deps.llmSocket?.open();
      if (params.stopped) recordStopped(call, params.stopped);
      const turn = crypto.randomUUID();
      const recall = recallFor(call);
      const runsSkills = keepsSkills(params);
      // The nui calls when it starts to listen. The events of the turn end it
      // on the dashboard, and a turn that fails may have none.
      showListening(call, turn, true);
      const registers = registersHere(call);
      const comparison = new VoiceComparison(call);
      let wakeWord = new Uint8Array(0);
      const events = talkEvents(rpc);
      return runTurn(call, rpc, incoming, params.rate, async (transcript) => {
        const sentences =
          transcript !== "" && (await registers) ? await replyWithSentences(call, transcript, turn, events, params.started_by) : null;
        if (sentences !== null) return sentences;
        return replyToTalk(
          call,
          transcript,
          { turn, handedBack: false, recall, runsSkills, comparison, startedBy: params.started_by },
          events,
        );
      }, {
        wakeWordBytes: params.wake_word_bytes,
        wakeWord: (pcm) => (wakeWord = pcm),
        ended: (speech) => comparison.start(speech(), wakeWord, params.rate),
        noWordsBytes: NO_WORDS_SECONDS * params.rate * 2,
        ignore: (reason) => ignoreTalk(call, reason, turn, params.started_by, comparison),
      }).catch((e) => {
        showListening(call, turn, false);
        throw e;
      });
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
          replyToTalk(call, transcript, { turn, handedBack: true, recall, runsSkills: keepsSkills(params) }, talkEvents(rpc)),
        { begin: (liveTurn) => liveTurn.said(params.text) },
      );
    }),
    // What the speaker says, for listen in the code on the device.
    hear: method(c, "GET /v1/hear", HearParams, (call, params, rpc) => {
      const incoming = needsStream(rpc);
      // What the code said before it listened goes before the answer.
      if (params.said?.length) recordSaid(call, params.said);
      const began = Date.now();
      const repeats = repeatsHere(call, params.said, began);
      return runTurn(
        call,
        rpc,
        incoming,
        params.rate,
        async (transcript, pcm) =>
          transcript !== "" && (await repeats)
            ? replyToRepeated(call, transcript, pcm(), params.rate, began)
            : replyToHear(call, params, transcript),
        // The choices help the speech recognition hear short words (ちょき).
        {
          begin: (liveTurn) => {
            if (params.choices) liveTurn.hint(params.choices);
          },
        },
      );
    }),
    ask: method(c, "POST /v1/ask", AskRequest, (call, params) => askReply(call, params)),
    // What the code looks up on the web while it runs.
    web_search: method(c, WEB_SEARCH_ROUTE, WebSearchRequest, (call, params) => webSearchReply(call, params)),
    fix: method(c, "POST /v1/fix", FixRequest, (call, params) => fixReply(call, params)),
    // The compiled code (mrb) of one of the nui's skills, attached to the result.
    "code.get": method(c, "GET /v1/code", CodeParams, async (call, params) => {
      const found = await call.deps.skills.code(call.deviceId, params.id);
      if (!found) throw new RpcError("not_found", "no such code");
      return new RpcAttached({ picoruby: found.picoruby }, found.bytes);
    }),
    // The code of the server accepts the proposal to make a skill, after the
    // speaker said yes: the coding job starts. The nui may go away before the
    // result, and then what it began is still finished.
    "skill.accept_proposal": method(c, "skill.accept_proposal", AcceptProposalParams, (call, params) =>
      finished(call, async () => ({ accepted: (await acceptProposal(call, "skill.accept_proposal", params.id)).accepted })),
    ),
    // The nui did not hear the answer to skill.accept_proposal, and said that it
    // would find out. Accepts the proposal if it had not come, when it still can,
    // and gives what to say: whether the skill is being made. null when the job
    // is over already, as its notice tells how it went.
    "skill.check_proposal": method(c, "skill.check_proposal", AcceptProposalParams, (call, params, rpc) =>
      finished(call, async () => {
        const accepted = await acceptProposal(call, "skill.check_proposal", params.id);
        const proposal = accepted.accepted ? null : await call.deps.skillProposals.find(call.deviceId, params.id);
        if (proposal?.accepted) return { speech: null, working: false };
        const name = accepted.accepted ? accepted.name : (proposal?.name ?? null);
        const speech = checkedProposalSpeech(name, accepted.accepted);
        rpc.afterResult(() => recordSaid(call, [speech]));
        return { speech, working: accepted.accepted };
      }),
    ),
    // The code of the server deletes a skill, after the speaker said yes. Its
    // owner can restore it in the dashboard.
    "skill.delete": method(c, "skill.delete", DeleteSkillParams, async (call, params) => {
      const deleted = await call.deps.skills.remove(call.deviceId, params.name);
      console.log({ rpc: "skill.delete", deviceId: call.deviceId, skill: params.name, deleted });
      return { deleted };
    }),
    // The nui asks while its coding job goes on, to tell by itself that the
    // skill is done, and once when it starts: what to say, or null, the code of
    // the server that asks what the coding agent wants to know, to run once the
    // nui has said the speech, or null, and whether a job still goes on.
    "skill.coding_job_news": method(c, "skill.coding_job_news", NoParams, async (call, _params, rpc) => {
      // Before the notices: a job that ends in between has its notice in them.
      const job = await call.deps.skillCodingJobNotices.open(call.deviceId);
      const speech = await noticeSpeech(call, rpc);
      const code = job?.state === "waiting_owner" ? await codeThatAsks(call, rpc) : null;
      return { speech, code, seconds: code === null ? null : QUESTION_SECONDS, working: job !== null };
    }),
    // The code of the server gives the answer to the question that it asked.
    "skill.answer_question": method(c, "skill.answer_question", AnswerQuestionParams, async (call, { id, answer }) => {
      const accepted = await call.deps.skillCodingJobQuestions.answer(call.deviceId, id, answer);
      console.log({ rpc: "skill.answer_question", deviceId: call.deviceId, answer, accepted });
      return { accepted };
    }),
    // A notification: what the code said with say after its last listen.
    said: method(c, "code say", SaidRequest, async (call, params) => recordSaid(call, params.said)),
    // A notification: the code started a skill with Skill.run. Recorded
    // without waiting for anything, as the methods run side by side: what the
    // skill says comes next, and goes after it.
    "skill.started": method(c, "skill started", SkillStartedParams, async (call, params) => recordSkillStarted(call, params)),
    // A notification: how a skill of the code that ended went, recorded and
    // kept with the skill's version.
    "skill.ended": method(c, "skill ended", SkillEndedParams, async (call, params) => {
      recordSkillEnded(call, params);
      const kept = call.deps.skills.ran(call.deviceId, params);
      // Kept also when the connection closes in the meantime.
      call.ctx?.waitUntil(kept.catch(() => {}));
      if (!(await kept)) console.warn({ rpc: "skill.ended", deviceId: call.deviceId, noSuchSkill: params.name, code: params.id });
    }),
  };
}

// Runs work to its end also when the connection closes before it: the runtime
// cancels an invocation whose client has gone, with all that waitUntil does not
// hold, even between two writes that belong together.
function finished<T>(call: RouteContext, work: () => Promise<T>): Promise<T> {
  const working = work();
  // An error goes to the nui as the reply of the call.
  call.ctx?.waitUntil(working.catch(() => {}));
  return working;
}

// Accepts the proposal of the nui, and records the job that it started.
async function acceptProposal(call: RouteContext, rpc: string, id: string): Promise<AcceptResult> {
  const accepted = await call.deps.skillProposals.accept(call.deviceId, id);
  console.log({ rpc, deviceId: call.deviceId, accepted });
  // The call that queued the job records it.
  if (accepted.accepted && !accepted.again) recordSkillCodingJob(call, accepted);
  return accepted;
}

// What the nui says of its jobs that ended, or null. They are marked told, and
// the speech recorded, once the result went out.
async function noticeSpeech(call: RouteContext, rpc: RpcCall): Promise<string | null> {
  const told = fitting(await call.deps.skillCodingJobNotices.unread(call.deviceId), "");
  if (told.length === 0) return null;
  const speech = textOf(told);
  rpc.afterResult(() => {
    new SentSkillCodingJobNotices(call).mark(told.map((n) => n.id));
    recordSaid(call, [speech]);
  });
  return speech;
}

// The code that asks the question of the nui's job, or null when there is none
// to ask now. It counts as asked once the result went out.
async function codeThatAsks(call: RouteContext, rpc: RpcCall): Promise<string | null> {
  const next = await call.deps.skillCodingJobQuestions.next(call.deviceId);
  if (!next) return null;
  const { code, problems } = await normalizeCodeKana(questionCode(next.name, next.question));
  if (problems.length > 0) {
    console.warn({ questionDropped: next.question.id, problems });
    return null;
  }
  rpc.afterResult(() => {
    const asked = call.deps.skillCodingJobQuestions.asked(next.question.id).catch((e) => console.warn({ questionNotMarked: String(e) }));
    call.ctx?.waitUntil(asked);
  });
  return code;
}

// Whether the nui keeps the skills and runs them with Skill.run: it runs the
// PicoRuby that compiles their mrb. The nui knows only the short hash that
// RUBY_DESCRIPTION shows (7 digits or more).
function keepsSkills({ pr }: { pr?: string }): boolean {
  return pr !== undefined && /^[0-9a-f]{7,40}$/.test(pr) && PICORUBY_REVISION.startsWith(pr);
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

// talk.heard and talk.speech, which go before the result. The notices of the
// reply are marked sent with its result.
function talkEvents(rpc: RpcCall): TalkEvents {
  return {
    heard: (turn) => void rpc.notify("talk.heard", { turn }),
    speech: (speech) => rpc.notify("talk.speech", { speech }),
    replied: (markSent) => rpc.afterResult(markSent),
  };
}

// Runs one LiveTurn over the call's audio. When the server hears the end of the
// speech, it sends "cancel", so that the nui stops sending and can show that it
// is thinking.
function runTurn(
  call: RouteContext,
  rpc: RpcCall,
  incoming: RpcCall["incoming"],
  rate: number,
  reply: (transcript: string, pcm: () => Uint8Array) => Promise<object>,
  {
    begin,
    wakeWordBytes = 0,
    wakeWord,
    ended,
    noWordsBytes,
    ignore,
  }: {
    begin?: (liveTurn: LiveTurn) => void;
    // The audio begins with this much of the wake word, which is not part of the
    // turn and goes to wakeWord.
    wakeWordBytes?: number;
    wakeWord?: (pcm: Uint8Array<ArrayBuffer>) => void;
    ended?: (speech: () => Uint8Array) => void;
  } & Pick<LiveTurnOptions, "noWordsBytes" | "ignore"> = {},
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
        noWordsBytes,
        ignore,
        replied: resolve,
        failed: (message) => reject(new Error(message)),
        // The nui ended it itself with "end" otherwise.
        ended: (reason, speech) => {
          ended?.(speech);
          if (reason === "silence" || reason === "max" || reason === "no_words") incoming?.cancel();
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
      const before: Uint8Array[] = [];
      let left = wakeWordBytes;
      incoming.onData = (chunk) => {
        if (left > 0) {
          before.push(chunk.subarray(0, left));
          chunk = chunk.subarray(left);
          left -= before[before.length - 1].byteLength;
          if (left === 0) wakeWord?.(joined(before));
        }
        if (chunk.byteLength > 0) liveTurn.audio(chunk);
      };
      // "tap" or "max" says why the nui ended it, for the logs.
      incoming.onEnd = (why) => void liveTurn.end(why ?? "device");
    }
  });
}
