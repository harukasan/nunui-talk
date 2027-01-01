import type { Feelings } from "../src/models/conversation/feelings";
import { dashboardStore } from "../src/models/conversation/store";
import type { Found } from "../src/clients/openai/web-search";
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { type Deps, type SkillCodingJobQuestions, Subrequests } from "../src/deps";
import type { ResponsesSocket } from "../src/clients/openai/socket";
import { handle } from "../src/index";
import { CANNOT_SAY } from "../src/models/reply/checked";
import { PICORUBY_REVISION } from "../src/picoruby/compile";
import { MAX_SPEECH_BYTES, NOT_HEARD, respond } from "../src/models/reply/reply";
import { Usage } from "../src/usage";
import { checkSyntax } from "../src/picoruby/syntax";
import type { SkillSummary, SkillWithVersion } from "../src/models/skills/values";
import type { StoredCode } from "../src/models/skills/code";
import { CONFIRM_FAILED, CONFIRM_SECONDS, confirmCode, confirmDeleteCode } from "../src/views/confirm";
import type { AcceptResult, CheckResult, ProposeResult } from "../src/models/skills/nui-proposals";
import type { SkillProposal } from "../src/models/skills/proposal";
import { checkKana } from "../src/aquestalk/check";
import type { SkillCodingJobNotice } from "../src/models/skill-coding-job/notices";
import { type RouteContext, SentSkillCodingJobNotices } from "../src/controllers/context";
import { joined } from "../src/live/turn";
import { People } from "../src/models/speaker-identification/people";
import { Registrations } from "../src/models/speaker-identification/registrations";
import { REPEAT_AFTER_ME, repeatCode, SENTENCES } from "../src/views/speaker-identification";
import "./tables";
import type { OpenSkillCodingJob } from "../src/models/skill-coding-job/values";

const PROPOSAL = "0b9f6a52-8a1e-4b7f-9d2c-3e4f5a6b7c8d";

const BASE = "http://nui.test";

function fakeDeps(): Deps {
  return {
    transcribe: vi.fn(async () => "かぞえて"),
    generator: {
      reply: vi.fn(async () => ({ speech: "いち。", skill: null, code: "puts(1)", seconds: 1, stop: false })),
      fix: vi.fn(async () => ({ speech: "なおしたよ。", skill: null, code: "puts(2)", seconds: 1, stop: false })),
      fixSpeech: vi.fn(async () => ({ speech: "かきなおしたよ。", skill: null, code: null, seconds: null, stop: false })),
      fixSkill: vi.fn(async () => ({ speech: "やりなおしたよ。", skill: null, code: null, seconds: null, stop: false })),
      fixProposal: vi.fn(async () => ({ speech: "かきなおしたよ。", skill: null, code: null, seconds: null, stop: false })),
    },
    choose: vi.fn(async (): Promise<string | null> => null),
    read: {
      number: vi.fn(async (): Promise<number | null> => null),
      word: vi.fn(async (): Promise<string | null> => null),
      answer: vi.fn(async (): Promise<string | null> => "ごま"),
    },
    readFeelings: vi.fn(async (): Promise<Feelings> => ({ feeling: "ふつう", mood: "のんびり" })),
    webSearch: vi.fn(async (): Promise<Found[] | null> => [{ answer: "はれだよ" }]),
    checkSyntax: vi.fn(async () => ({ ok: true as const })),
    detectEnd: vi.fn(() => ({ append: vi.fn(), finish: vi.fn(async () => null), hint: vi.fn(), words: vi.fn(() => "unknown" as const), speeches: () => [], close: vi.fn() })),
    readVoice: vi.fn(async (): Promise<Float32Array | null> => null),
    warmVoice: vi.fn(async () => {}),
    skills: {
      usable: vi.fn(async (): Promise<SkillSummary[]> => []),
      get: vi.fn(async (): Promise<SkillWithVersion | null> => null),
      remove: vi.fn(async () => false),
      code: vi.fn(async (): Promise<StoredCode | null> => null),
      compiled: vi.fn(async (skill: SkillWithVersion) => ({ id: `code${skill.version.id}`.padEnd(16, "0"), bytes: 100 })),
      ran: vi.fn(async () => true),
    },
    skillProposals: {
      propose: vi.fn(async (_nuiId: string | null, { name }: SkillProposal): Promise<ProposeResult> => ({ id: PROPOSAL, name, remakes: false })),
      accept: vi.fn(async (): Promise<AcceptResult> => ({ accepted: false, why: "not_found" })),
      check: vi.fn(async (): Promise<CheckResult> => ({ accepted: false, why: "not_found", name: null, over: false })),
    },
    skillCodingJobNotices: {
      unread: vi.fn(async (): Promise<SkillCodingJobNotice[]> => []),
      sent: vi.fn(async () => {}),
      open: vi.fn(async (): Promise<OpenSkillCodingJob | null> => null),
    },
    skillCodingJobQuestions: {
      next: vi.fn(async (): ReturnType<SkillCodingJobQuestions["next"]> => null),
      asked: vi.fn(async () => {}),
      answer: vi.fn(async () => true),
    },
    record: vi.fn(async () => {}),
    listening: vi.fn(async () => {}),
    usage: new Usage(),
  };
}

function postJson(path: string, body: unknown) {
  return new Request(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// Sends `frames` over a ぬいRPC socket, and returns the frames that come back
// until every call among them has its result or error. The socket is closed then.
async function rpcExchange(deps: Deps | (() => Deps), frames: (string | Uint8Array)[], path = "/v1/rpc?v=1") {
  const res = await handle(new Request(`${BASE}${path}`, { headers: { Upgrade: "websocket" } }), env, deps);
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const waiting = new Set(
    frames.flatMap((f) => {
      if (typeof f !== "string") return [];
      const { id, method } = JSON.parse(f) as { id?: number; method?: string };
      return id !== undefined && method !== undefined ? [id] : [];
    }),
  );
  const received: Record<string, unknown>[] = [];
  const answered = new Promise<void>((resolve) => {
    if (waiting.size === 0) resolve();
    ws.addEventListener("message", (e) => {
      const frame = JSON.parse(String(e.data)) as Record<string, unknown>;
      received.push(frame);
      if (frame.method === undefined && typeof frame.id === "number") waiting.delete(frame.id);
      if (waiting.size === 0) resolve();
    });
  });
  for (const frame of frames) ws.send(frame);
  await answered;
  ws.close(1000, "done");
  // Lets the records after the replies go out.
  await new Promise((resolve) => setTimeout(resolve, 10));
  return received;
}

function fixCall(params: { transcript: string; code: string; error: string }) {
  return JSON.stringify({ id: 1, method: "fix", params });
}

// A talk call with 0.1 s of audio, which a tap ends.
function talkCall(params: object = {}) {
  return [
    JSON.stringify({ id: 1, method: "talk", params, stream: true }),
    new Uint8Array(3200),
    JSON.stringify({ method: "end", params: { id: 1, why: "tap" } }),
  ];
}

describe("GET /healthz", () => {
  it("returns ok", async () => {
    const res = await handle(new Request(`${BASE}/healthz`), env, fakeDeps());
    expect(await res.text()).toBe("ok");
  });
});

describe("POST /v1/text", () => {
  it("skips STT and returns the reply", async () => {
    const deps = fakeDeps();
    const res = await handle(postJson("/v1/text", { text: "こんにちは" }), env, deps);
    expect(await res.json()).toMatchObject({ transcript: "こんにちは", speech: "いち。" });
    expect(deps.transcribe).not.toHaveBeenCalled();
  });

  it("reports the time of each step in Server-Timing", async () => {
    const res = await handle(postJson("/v1/text", { text: "かぞえて" }), env, fakeDeps());
    const timing = res.headers.get("server-timing") ?? "";
    for (const step of ["llm", "syntax"]) expect(timing).toMatch(new RegExp(`${step};dur=\\d+`));
  });

  it("rejects an invalid body with 400", async () => {
    const res = await handle(postJson("/v1/text", { text: "" }), env, fakeDeps());
    expect(res.status).toBe(400);
  });
});

describe("mTLS", () => {
  const mtlsEnv = { ...env, REQUIRE_MTLS: "true" };
  const withCert = (certVerified: string, certRevoked = "0") =>
    new Request(`${BASE}/v1/text`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "やあ" }),
      cf: { tlsClientAuth: { certVerified, certRevoked, certFingerprintSHA256: "abc" } },
    });

  it("rejects a request without a verified client certificate", async () => {
    expect((await handle(withCert("NONE"), mtlsEnv, fakeDeps())).status).toBe(403);
  });

  it("accepts a request with a verified client certificate", async () => {
    expect((await handle(withCert("SUCCESS"), mtlsEnv, fakeDeps())).status).toBe(200);
  });

  it("rejects a revoked client certificate", async () => {
    expect((await handle(withCert("SUCCESS", "1"), mtlsEnv, fakeDeps())).status).toBe(403);
  });

  it("knows the nui by the certificate's CN, and by its fingerprint without one", async () => {
    const deviceOf = async (tlsClientAuth: object) => {
      const deps = fakeDeps();
      const req = new Request(`${BASE}/v1/text`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "やあ" }),
        cf: { tlsClientAuth: { certVerified: "SUCCESS", certRevoked: "0", certFingerprintSHA256: "abc", ...tlsClientAuth } },
      });
      expect((await handle(req, mtlsEnv, deps)).status).toBe(200);
      return vi.mocked(deps.record).mock.calls.at(-1)?.[0].deviceId;
    };
    expect(await deviceOf({ certSubjectDNRFC2253: "CN=nunui-1" })).toBe("nunui-1");
    expect(await deviceOf({ certSubjectDNRFC2253: "O=Example,CN=nunui\\,2" })).toBe("nunui,2");
    // An escaped "," in another value does not start a CN.
    expect(await deviceOf({ certSubjectDNRFC2253: "O=example\\,CN=nunui-1,CN=nunui-2" })).toBe("nunui-2");
    expect(await deviceOf({ certSubjectDNRFC2253: "CN=\\E3\\81\\AC\\E3\\81\\84+O=x" })).toBe("ぬい");
    expect(await deviceOf({ certSubjectDNRFC2253: "O=Example" })).toBe("abc");
    expect(await deviceOf({})).toBe("abc");
  });

  it("does not require a certificate for /healthz", async () => {
    const res = await handle(new Request(`${BASE}/healthz`), mtlsEnv, fakeDeps());
    expect(res.status).toBe(200);
  });
});

it("returns 404 for unknown routes", async () => {
  expect((await handle(new Request(`${BASE}/nope`), env, fakeDeps())).status).toBe(404);
});

describe("syntax check", () => {
  it("asks the LLM to fix code that does not compile", async () => {
    const deps = { ...fakeDeps(), checkSyntax };
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech: "いち。", skill: null, code: "3.times do", seconds: 1, stop: false });
    const res = await handle(postJson("/v1/text", { text: "ならして" }), env, deps);
    expect(await res.json()).toMatchObject({ code: "puts(2)" });
    expect(deps.generator.fix).toHaveBeenCalledWith(
      expect.objectContaining({ code: "3.times do", error: expect.stringContaining("syntax error") }),
    );
  });

  it("drops the code when it still does not compile", async () => {
    const deps = { ...fakeDeps(), checkSyntax };
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech: "いち。", skill: null, code: "def (", seconds: 1, stop: false });
    vi.mocked(deps.generator.fix).mockResolvedValue({ speech: "なおしたよ。", skill: null, code: "def (", seconds: 1, stop: false });
    const res = await handle(postJson("/v1/text", { text: "ならして" }), env, deps);
    expect(await res.json()).toEqual({ transcript: "ならして", speech: "いち。", skill: null, code: null, seconds: null, stop: false });
    expect(deps.generator.fix).toHaveBeenCalledTimes(2);
  });

  it("does not check a reply without code", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech: "こんにちわ。", skill: null, code: null, seconds: null, stop: false });
    await handle(postJson("/v1/text", { text: "やあ" }), env, deps);
    expect(deps.checkSyntax).not.toHaveBeenCalled();
  });
});

describe("skills in a reply", () => {
  const light: SkillWithVersion = {
    id: 1,
    deviceId: "",
    name: "ひかる",
    state: "active",
    activeVersion: 2,
    createdAt: 0,
    updatedAt: 0, deletedAt: null,
    version: {
      id: 5,
      skillId: 1,
      number: 2,
      summary: "ペンライトを光らせる",
      source: "Light.color 255, 0, 0\n",
      args: [],
      seconds: 7,
      note: null,
      review: null,
      createdAt: 0,
    },
  };
  const withSkill = () => {
    const deps = fakeDeps();
    vi.mocked(deps.skills.usable).mockResolvedValue([{ name: "ひかる", summary: "ペンライトを光らせる" }]);
    vi.mocked(deps.skills.get).mockImplementation(async (_deviceId, name) => (name === "ひかる" ? light : null));
    return deps;
  };
  const calling = (skill: string) => ({ speech: "ひかるね。", skill, code: null, seconds: null, stop: false });

  it("shows the LLM the skills of the nui", async () => {
    const deps = withSkill();
    await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(deps.skills.usable).toHaveBeenCalledWith(null);
    expect(deps.generator.reply).toHaveBeenCalledWith(
      "ひかって",
      expect.objectContaining({ skills: [{ name: "ひかる", summary: "ペンライトを光らせる" }] }),
    );
  });

  it("sends the code of the skill that the reply calls", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
    const res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(await res.json()).toEqual({
      transcript: "ひかって",
      speech: "ひかるね。",
      skill: "ひかる",
      code: "Light.color 255, 0, 0\n",
      seconds: 7,
      stop: false,
    });
    expect(deps.skills.get).toHaveBeenCalledWith(null, "ひかる");
    // The code was checked when the skill was saved.
    expect(deps.checkSyntax).not.toHaveBeenCalled();
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ skill: "ひかる", skillVersion: 2, code: "Light.color 255, 0, 0\n" }));
  });

  it("keeps the skill when only the speech is written again", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue({ ...calling("ひかる"), speech: "光るね" });
    const res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(await res.json()).toMatchObject({ speech: "かきなおしたよ。", skill: "ひかる", code: "Light.color 255, 0, 0\n" });
    expect(deps.generator.fixSpeech).toHaveBeenCalled();
  });

  it("replies without the skill when the skill cannot be read", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
    vi.mocked(deps.skills.get).mockRejectedValue(new Error("store down"));
    const res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ speech: "ひかるね。", skill: null, code: null });
  });

  it("rewrites the say strings of a skill for the chip, and drops one it cannot say", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
    const saying = (source: string) => ({ ...light, version: { ...light.version, source } });
    vi.mocked(deps.skills.get).mockResolvedValue(saying('say "ネェ、ひかるよ!"\n'));
    let res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(await res.json()).toMatchObject({ skill: "ひかる", code: 'say "ねー、ひかるよ。"\n' });
    vi.mocked(deps.skills.get).mockResolvedValue(saying('say "今日"\n'));
    res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(await res.json()).toMatchObject({ skill: null, code: null });
  });

  it("sends the code of the skill over ぬいRPC too", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
    const frames = await rpcExchange(deps, [JSON.stringify({ id: 1, method: "think", params: { text: "ひかって" } })]);
    expect(frames.at(-1)).toEqual({
      id: 1,
      result: { transcript: "ひかって", speech: "ひかるね。", skill: "ひかる", code: "Light.color 255, 0, 0\n", seconds: 7, stop: false },
    });
    expect(deps.skills.usable).toHaveBeenCalledWith(null);
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ skill: "ひかる", skillVersion: 2, rpc: true }));
  });

  it("asks again once for a skill that the nui does not have", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("おどる"));
    vi.mocked(deps.generator.fixSkill).mockResolvedValue({ ...calling("ひかる"), speech: "ちがうせりふ。" });
    const res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    // The speech stays, as it may have gone out already.
    expect(await res.json()).toMatchObject({ speech: "ひかるね。", skill: "ひかる", seconds: 7 });
    expect(deps.generator.fixSkill).toHaveBeenCalledWith(
      { transcript: "ひかって", speech: "ひかるね。", skill: "おどる" },
      [{ name: "ひかる", summary: "ペンライトを光らせる" }],
      false,
    );
  });

  describe("with arguments", () => {
    const lookup: SkillWithVersion = {
      ...light,
      name: "しらべる",
      version: { ...light.version, source: "puts Skill.args[:method]\n", args: [{ name: "method", type: "string", description: "メソッドの名前" }] },
    };
    const given = [{ name: "method", value: "String#sub" }];
    // The reply of the LLM, as a nui that keeps skills gets it.
    const answered = async (deps: Deps) => {
      vi.mocked(deps.skills.usable).mockResolvedValue([{ name: "しらべる", summary: "s", args: lookup.version.args }]);
      vi.mocked(deps.skills.get).mockImplementation(async (_deviceId, name) => (name === "しらべる" ? lookup : null));
      const params = { text: "String#subをしらべて", pr: PICORUBY_REVISION };
      return (await rpcExchange(deps, [JSON.stringify({ id: 1, method: "think", params })])).at(-1) as { result: Record<string, unknown> };
    };

    it("runs the skill with what the LLM gave", async () => {
      const deps = fakeDeps();
      vi.mocked(deps.generator.reply).mockResolvedValue({ ...calling("しらべる"), skill_args: given });
      const { result } = await answered(deps);
      expect(result).toMatchObject({ skill: "しらべる", code: 'Skill.run("しらべる", method: "String#sub")', skills: [{ name: "しらべる" }] });
      expect(result).not.toHaveProperty("skill_args");
      expect(deps.generator.reply).toHaveBeenCalledWith("String#subをしらべて", expect.objectContaining({ skillRun: true, skillArgs: true }));
    });

    it("leaves out one that the skill does not have, and still runs the skill", async () => {
      const deps = fakeDeps();
      vi.mocked(deps.generator.reply).mockResolvedValue({ ...calling("しらべる"), skill_args: [{ name: "size", value: "3" }] });
      expect((await answered(deps)).result).toMatchObject({ skill: "しらべる", code: 'Skill.run("しらべる")' });
      vi.mocked(deps.generator.reply).mockResolvedValue({ ...calling("しらべる"), skill_args: null });
      expect((await answered(deps)).result).toMatchObject({ skill: "しらべる", code: 'Skill.run("しらべる")' });
    });

    it("keeps them when only the speech is written again, and takes those of the skill chosen again", async () => {
      const deps = fakeDeps();
      vi.mocked(deps.generator.reply).mockResolvedValue({ ...calling("しらべる"), speech: "調べるね", skill_args: given });
      expect((await answered(deps)).result).toMatchObject({ speech: "かきなおしたよ。", code: 'Skill.run("しらべる", method: "String#sub")' });
      vi.mocked(deps.generator.reply).mockResolvedValue({ ...calling("ない"), skill_args: [{ name: "method", value: "x" }] });
      vi.mocked(deps.generator.fixSkill).mockResolvedValue({ ...calling("しらべる"), skill_args: given });
      expect((await answered(deps)).result).toMatchObject({ code: 'Skill.run("しらべる", method: "String#sub")' });
      expect(deps.generator.fixSkill).toHaveBeenCalledWith(expect.anything(), expect.anything(), true);
    });
  });

  it("drops a skill that is still missing, and checks the code written instead", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("おどる"));
    vi.mocked(deps.generator.fixSkill).mockResolvedValue({ ...calling("うたう"), code: "puts(3)", seconds: 1 });
    const res = await handle(postJson("/v1/text", { text: "おどって" }), env, deps);
    expect(await res.json()).toMatchObject({ skill: null, code: "puts(3)", seconds: 1 });
    expect(deps.generator.fixSkill).toHaveBeenCalledTimes(1);
    expect(deps.checkSyntax).toHaveBeenCalledWith("puts(3)");
  });

  it("drops a skill at once when the nui has none", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
    const res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(await res.json()).toMatchObject({ skill: null, code: null });
    expect(deps.generator.fixSkill).not.toHaveBeenCalled();
    expect(deps.generator.reply).toHaveBeenCalledWith("ひかって", expect.objectContaining({ skills: [] }));
  });

  it("replies when the skills cannot be read", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skills.usable).mockRejectedValue(new Error("store is down"));
    const res = await handle(postJson("/v1/text", { text: "かぞえて" }), env, deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ speech: "いち。", code: "puts(1)" });
  });

  // A nui that keeps the skills and runs them with Skill.run.
  const keeping = (text: string, pr = PICORUBY_REVISION.slice(0, 7)) =>
    JSON.stringify({ id: 1, method: "think", params: { text, pr } });
  const lightRef = { name: "ひかる", id: "code500000000000", seconds: 7, bytes: 100 };

  it("names the skill in place of its source to a nui that keeps skills", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
    const frames = await rpcExchange(deps, [keeping("ひかって")]);
    expect(frames.at(-1)).toEqual({
      id: 1,
      result: {
        transcript: "ひかって",
        speech: "ひかるね。",
        skill: "ひかる",
        code: 'Skill.run("ひかる")',
        seconds: 7,
        stop: false,
        skills: [lightRef],
      },
    });
    expect(deps.skills.compiled).toHaveBeenCalledWith(light, light.version.source);
    expect(deps.generator.reply).toHaveBeenCalledWith("ひかって", expect.objectContaining({ skillRun: true }));
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ skill: "ひかる", skillVersion: 2, rpc: true }));
  });

  it("sends the source to a nui that runs another PicoRuby, or does not tell which", async () => {
    for (const frame of [keeping("ひかって", "0000000"), keeping("ひかって", ""), JSON.stringify({ id: 1, method: "think", params: { text: "ひかって" } })]) {
      const deps = withSkill();
      vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
      const frames = await rpcExchange(deps, [frame]);
      expect(frames.at(-1)).toEqual({ id: 1, result: expect.objectContaining({ code: "Light.color 255, 0, 0\n" }) });
      expect((frames.at(-1) as { result: object }).result).not.toHaveProperty("skills");
      expect(deps.generator.reply).toHaveBeenCalledWith("ひかって", expect.objectContaining({ skillRun: false }));
    }
  });

  it("sends the source of a skill whose name Skill.run cannot call, to a nui that keeps skills", async () => {
    const deps = withSkill();
    const named = { ...light, name: "ひかる#1" };
    vi.mocked(deps.skills.get).mockResolvedValue(named);
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる#1"));
    const frames = await rpcExchange(deps, [keeping("ひかって")]);
    expect(frames.at(-1)).toEqual({ id: 1, result: expect.objectContaining({ skill: "ひかる#1", code: "Light.color 255, 0, 0\n", seconds: 7, skills: [] }) });
  });

  it("lets a code run the skills of a nui that keeps them", async () => {
    const deps = withSkill();
    const code = '2.times { Skill.run("ひかる") }\nputs 1';
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech: "ひかるね。", skill: null, code, seconds: 15, stop: false });
    const frames = await rpcExchange(deps, [keeping("2かいひかって")]);
    expect(frames.at(-1)).toEqual({ id: 1, result: expect.objectContaining({ skill: null, code, seconds: 15, skills: [lightRef] }) });
    expect(deps.generator.fix).not.toHaveBeenCalled();
  });

  it("has the LLM fix a code that runs a skill the nui does not have", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech: "おどるね。", skill: null, code: 'Skill.run("おどる")', seconds: 3, stop: false });
    const frames = await rpcExchange(deps, [keeping("おどって")]);
    expect(frames.at(-1)).toEqual({ id: 1, result: expect.objectContaining({ speech: "おどるね。", code: "puts(2)" }) });
    expect(deps.generator.fix).toHaveBeenCalledWith({
      transcript: "おどって",
      code: 'Skill.run("おどる")',
      error: 'Skill.run("おどる"): this nui has no skill of that name. The skills of this nui are: ひかる.',
    });
  });

  it("has the LLM write a code without Skill for a nui that does not keep skills", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech: "ひかるね。", skill: null, code: 'Skill.run("ひかる")', seconds: 7, stop: false });
    const res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(await res.json()).toMatchObject({ code: "puts(2)" });
    expect(deps.generator.fix).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("write the code without Skill") }));
  });

  it("does not send a skill that runs other skills to a nui that does not keep skills", async () => {
    const deps = withSkill();
    vi.mocked(deps.skills.get).mockResolvedValue({ ...light, version: { ...light.version, source: 'Skill.run("うた")\n' } });
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
    const res = await handle(postJson("/v1/text", { text: "ひかって" }), env, deps);
    expect(await res.json()).toMatchObject({ speech: "ひかるね。", skill: null, code: null });
  });

  it("replies without the skill when its code cannot be compiled or the store fails", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.reply).mockResolvedValue(calling("ひかる"));
    vi.mocked(deps.skills.compiled).mockRejectedValue(new Error("store down"));
    let frames = await rpcExchange(deps, [keeping("ひかって")]);
    expect(frames.at(-1)).toEqual({ id: 1, result: expect.objectContaining({ speech: "ひかるね。", skill: null, code: null }) });
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech: "ひかるね。", skill: null, code: 'Skill.run("ひかる")', seconds: 7, stop: false });
    frames = await rpcExchange(deps, [keeping("ひかって")]);
    expect(frames.at(-1)).toEqual({ id: 1, result: expect.objectContaining({ speech: "ひかるね。", code: null, seconds: null }) });
  });

  it("does not let fixed code call a skill", async () => {
    const deps = withSkill();
    vi.mocked(deps.generator.fix).mockResolvedValue(calling("ひかる"));
    const frames = await rpcExchange(deps, [fixCall({ transcript: "ひかって", code: "x(", error: "boom" })]);
    expect(frames).toEqual([{ id: 1, result: expect.objectContaining({ skill: null, code: null }) }]);
  });
});

describe("GET /v1/rpc, code.get", () => {
  // Calls code.get and gathers the frames until the attachment has all its bytes.
  async function codeGet(deps: Deps, params: object) {
    const res = await handle(new Request(`${BASE}/v1/rpc?v=1`, { headers: { Upgrade: "websocket" } }), env, deps);
    const ws = res.webSocket!;
    ws.accept();
    const texts: Record<string, unknown>[] = [];
    // The binary frames come as Blobs here.
    const blobs: Blob[] = [];
    const done = new Promise<void>((resolve) => {
      let left = -1;
      ws.addEventListener("message", (e) => {
        if (typeof e.data === "string") {
          const frame = JSON.parse(e.data) as Record<string, unknown>;
          texts.push(frame);
          left = typeof frame.bytes === "number" ? frame.bytes : 0;
        } else {
          blobs.push(e.data as Blob);
          left -= (e.data as Blob).size;
        }
        if (left === 0) resolve();
      });
    });
    ws.send(JSON.stringify({ id: 1, method: "code.get", params }));
    await done;
    ws.close(1000, "done");
    const binaries = await Promise.all(blobs.map(async (b) => new Uint8Array(await b.arrayBuffer())));
    return { texts, binaries };
  }

  it("attaches the compiled code of the nui's skill to the result", async () => {
    const deps = fakeDeps();
    const bytes = new Uint8Array(5000).map((_, i) => i % 251);
    vi.mocked(deps.skills.code).mockResolvedValue({ id: "0123456789abcdef", picoruby: "abc", versionId: 1, bytes, seconds: 3 });
    const { texts, binaries } = await codeGet(deps, { id: "0123456789abcdef" });
    expect(texts).toEqual([{ id: 1, result: { picoruby: "abc" }, bytes: 5000 }]);
    expect(binaries.map((b) => b.byteLength)).toEqual([4096, 904]);
    expect(new Uint8Array([...binaries[0], ...binaries[1]])).toEqual(bytes);
    expect(deps.skills.code).toHaveBeenCalledWith(null, "0123456789abcdef");
  });

  it("answers not_found for a code it does not have, and bad_params for a bad id", async () => {
    const deps = fakeDeps();
    expect((await codeGet(deps, { id: "0123456789abcdef" })).texts).toEqual([
      { id: 1, error: "not_found", message: "no such code" },
    ]);
    expect((await codeGet(deps, { id: "../x" })).texts).toEqual([expect.objectContaining({ id: 1, error: "bad_params" })]);
  });
});

describe("speech for AquesTalk", () => {
  function reply(speech: string, code: string | null = null) {
    return { speech, skill: null, code, seconds: code ? 1 : null, stop: false };
  }

  it("rewrites the speech as the chip reads it", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue(reply("ネェ、すごい!"));
    const res = await handle(postJson("/v1/text", { text: "やあ" }), env, deps);
    expect(await res.json()).toMatchObject({ speech: "ねー、すごい。" });
    expect(deps.generator.fixSpeech).not.toHaveBeenCalled();
  });

  it("tells the LLM the feelings and records them, and the nui does not get them", async () => {
    const deps = fakeDeps();
    const feelings: Feelings = {
      feeling: "うれしい",
      mood: "ごきげん",
      feelingsReading: { version: 2, feeling: { うれしい: 0.9 }, mood: { ごきげん: 0.8 }, brightness: 4.2, energy: 3.5 },
    };
    vi.mocked(deps.readFeelings).mockResolvedValue(feelings);
    vi.mocked(deps.generator.reply).mockResolvedValue(reply("今日は晴れ"));
    const body = await (await handle(postJson("/v1/text", { text: "ありがとう" }), env, deps)).json();
    expect(body).not.toHaveProperty("mood");
    expect(body).not.toHaveProperty("feelingsReading");
    expect(deps.generator.reply).toHaveBeenCalledWith("ありがとう", expect.objectContaining({ feelings }));
    expect(deps.generator.fixSpeech).toHaveBeenCalledWith(expect.objectContaining({ told: expect.objectContaining({ feelings }) }));
    expect(deps.record).toHaveBeenLastCalledWith(expect.objectContaining(feelings));
  });

  it("replies without the feelings when they cannot be read", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.readFeelings).mockRejectedValue(new Error("Request timed out."));
    expect((await handle(postJson("/v1/text", { text: "ありがとう" }), env, deps)).status).toBe(200);
    expect(deps.generator.reply).toHaveBeenCalledWith("ありがとう", expect.objectContaining({ feelings: null }));
    expect(vi.mocked(deps.record).mock.calls.at(-1)![0]).not.toHaveProperty("mood");
  });

  it("asks the LLM to write the speech again when the chip cannot read it", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue(reply("今日は晴れ"));
    const res = await handle(postJson("/v1/text", { text: "てんきは" }), env, deps);
    expect(await res.json()).toMatchObject({ speech: "かきなおしたよ。" });
    expect(deps.generator.fixSpeech).toHaveBeenCalledWith(
      expect.objectContaining({ speech: "今日は晴れ。", error: expect.stringContaining("今") }),
    );
  });

  it("apologizes when the speech still cannot be read", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue(reply("今日は晴れ"));
    vi.mocked(deps.generator.fixSpeech).mockResolvedValue(reply("まだ漢字"));
    const res = await handle(postJson("/v1/text", { text: "てんきは" }), env, deps);
    expect(await res.json()).toMatchObject({ speech: CANNOT_SAY });
    expect(deps.generator.fixSpeech).toHaveBeenCalledTimes(2);
  });

  it("rewrites the kana of say in the code", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue(reply("いいよ。", 'n = 3\nsay("ネェ、#{n}カイ")'));
    const res = await handle(postJson("/v1/text", { text: "かぞえて" }), env, deps);
    expect(await res.json()).toMatchObject({ code: 'n = 3\nsay("ねー、#{n}かい。")' });
  });

  it("asks the LLM to fix a say string the chip cannot read", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue(reply("いいよ。", 'say("天気")'));
    await handle(postJson("/v1/text", { text: "いって" }), env, deps);
    expect(deps.generator.fix).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'say("天気。")', error: expect.stringContaining("say") }),
    );
  });

  it("lets the speech be empty", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue(reply("", 'say("はい")'));
    const res = await handle(postJson("/v1/text", { text: "いって" }), env, deps);
    expect(await res.json()).toMatchObject({ speech: "", code: 'say("はい。")' });
    expect(deps.generator.fixSpeech).not.toHaveBeenCalled();
  });

  it("keeps the checked speech when the code is fixed", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue(reply("いいよ。", "3.times do"));
    vi.mocked(deps.generator.fix).mockResolvedValue(reply("漢字", "puts(2)"));
    const res = await handle(postJson("/v1/text", { text: "ならして" }), { ...env }, { ...deps, checkSyntax });
    expect(await res.json()).toMatchObject({ speech: "いいよ。", code: "puts(2)" });
    expect(deps.generator.fixSpeech).not.toHaveBeenCalled();
  });

  it("does not send speech early that the chip cannot read", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockImplementation(async (_transcript, { onSpeech } = {}) => {
      onSpeech?.("天気");
      return reply("天気");
    });
    const frames = await rpcExchange(deps, talkCall());
    expect(frames).toEqual([
      { method: "talk.heard", params: { id: 1, turn: expect.any(String) } },
      { id: 1, result: { transcript: "かぞえて", ...reply("かきなおしたよ。") } },
    ]);
  });

  it("sends early speech rewritten as the reply will be", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockImplementation(async (_transcript, { onSpeech } = {}) => {
      onSpeech?.("ネェ");
      return reply("ネェ");
    });
    const frames = await rpcExchange(deps, talkCall());
    expect(frames).toEqual([
      { method: "talk.heard", params: { id: 1, turn: expect.any(String) } },
      { method: "talk.speech", params: { id: 1, speech: "ねー。" } },
      { id: 1, result: { transcript: "かぞえて", ...reply("ねー。") } },
    ]);
  });
});

describe("dashboard events", () => {
  it("records what /v1/text heard and replied", async () => {
    const deps = fakeDeps();
    await handle(postJson("/v1/text", { text: "かぞえて" }), env, deps);
    expect(deps.record).toHaveBeenCalledWith(
      expect.objectContaining({
        route: "POST /v1/text",
        transcript: "かぞえて",
        speech: "いち。",
        code: "puts(1)",
        timings: expect.objectContaining({ llm: expect.any(Number) }),
      }),
    );
  });

  it("records a turn where nothing was heard", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockResolvedValue("");
    await rpcExchange(deps, talkCall());
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ transcript: "", speech: NOT_HEARD }));
  });

  it("replies even when the dashboard fails", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.record).mockRejectedValue(new Error("down"));
    const res = await handle(postJson("/v1/text", { text: "かぞえて" }), env, deps);
    expect(res.status).toBe(200);
  });
});

describe("dashboard pages", () => {
  const page = (path: string, headers: Record<string, string> = {}) =>
    new Request(`${BASE}${path}`, { headers });

  it("serves the page without a client certificate", async () => {
    const res = await handle(page("/dashboard"), { ...env, REQUIRE_MTLS: "true" }, fakeDeps());
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Nunui Talk");
  });

  it("is closed without the token of Cloudflare Access", async () => {
    const closed = { ...env, REQUIRE_ACCESS: "true", ACCESS_TEAM_DOMAIN: "nui.cloudflareaccess.com", ACCESS_AUD: "aud" };
    expect((await handle(page("/dashboard"), closed, fakeDeps())).status).toBe(403);
    expect((await handle(page("/dashboard/events"), closed, fakeDeps())).status).toBe(403);
  });

  it("is closed when REQUIRE_ACCESS is not set", async () => {
    const { REQUIRE_ACCESS: _, ...unset } = env;
    expect((await handle(page("/dashboard"), unset as Env, fakeDeps())).status).toBe(403);
  });

  it("is closed until Access is set up", async () => {
    const res = await handle(
      page("/dashboard", { "cf-access-jwt-assertion": "a.b.c" }),
      { ...env, REQUIRE_ACCESS: "true" },
      fakeDeps(),
    );
    expect(res.status).toBe(403);
  });

  it("does not open the device routes to Access", async () => {
    const res = await handle(postJson("/v1/text", { text: "かぞえて" }), { ...env, REQUIRE_MTLS: "true" }, fakeDeps());
    expect(res.status).toBe(403);
  });

  it("returns the stored events, oldest first", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    for (const transcript of ["いち", "に", "さん"]) {
      await store.add({ at: Date.now(), route: "POST /v1/text", deviceId: null, transcript, timings: {} });
    }
    const all = (await (await handle(page("/dashboard/events"), env, fakeDeps())).json()) as {
      events: { id: number; transcript: string }[];
    };
    expect(all.events.map((e) => e.transcript)).toEqual(["いち", "に", "さん"]);
    const res = await handle(page(`/dashboard/events?before=${all.events[2].id}`), env, fakeDeps());
    const before = (await res.json()) as { events: { transcript: string }[] };
    expect(before.events.map((e) => e.transcript)).toEqual(["いち", "に"]);
  });

  it("sends a page that connects again the events it missed", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    for (const transcript of ["みた", "のがした1", "のがした2"]) {
      await store.add({ at: 1, route: "POST /v1/text", deviceId: null, transcript, timings: {} });
    }
    const seen = (await store.list(null, 3))[0].id;
    const res = await handle(page(`/dashboard/ws?after=${seen}`, { upgrade: "websocket" }), env, fakeDeps());
    const socket = res.webSocket!;
    const messages: { events: { transcript: string }[] }[] = [];
    socket.addEventListener("message", (e) => messages.push(JSON.parse(e.data as string)));
    socket.accept();
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(messages[0].events.map((e) => e.transcript)).toEqual(["のがした1", "のがした2"]);
    socket.close();
  });

  it("rejects a bad before", async () => {
    expect((await handle(page("/dashboard/events?before=x"), env, fakeDeps())).status).toBe(400);
  });

  it("sends the recent events and then each new one over a WebSocket", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    await store.add({ at: 1, route: "POST /v1/text", deviceId: null, transcript: "まえ", timings: {} });
    const res = await handle(page("/dashboard/ws", { upgrade: "websocket" }), env, fakeDeps());
    expect(res.status).toBe(101);
    const socket = res.webSocket!;
    const messages: { events: { transcript: string }[] }[] = [];
    socket.addEventListener("message", (e) => messages.push(JSON.parse(e.data as string)));
    socket.accept();
    await store.add({ at: 2, route: "POST /v1/text", deviceId: null, transcript: "あと", timings: {} });
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    expect(messages[0].events.at(-1)?.transcript).toBe("まえ");
    expect(messages[1].events.map((e) => e.transcript)).toEqual(["あと"]);
    socket.close();
  });
});

describe("a nui that listens, on the dashboard", () => {
  it("is told to the open pages, and not kept", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    const before = await store.list(null, 30);
    const res = await handle(new Request(`${BASE}/dashboard/ws`, { headers: { upgrade: "websocket" } }), env, fakeDeps());
    const socket = res.webSocket!;
    const messages: unknown[] = [];
    socket.addEventListener("message", (e) => messages.push(JSON.parse(e.data as string)));
    socket.accept();
    await store.listening("t1", true);
    await store.listening("t1", false);
    await vi.waitFor(() => expect(messages).toHaveLength(3));
    expect(messages.slice(1)).toEqual([{ listening: { turn: "t1", on: true } }, { listening: { turn: "t1", on: false } }]);
    expect(await store.list(null, 30)).toEqual(before);
    socket.close();
  });
});

describe("clearing the dashboard", () => {
  const post = (headers: Record<string, string> = {}) =>
    new Request(`${BASE}/dashboard/clear`, { method: "POST", headers });

  it("hides the events so far, and shows the next", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    await store.add({ at: 1, route: "POST /v1/text", deviceId: null, transcript: "まえ", timings: {} });
    const res = await handle(post({ "x-nui-dashboard": "clear" }), env, fakeDeps());
    expect(res.status).toBe(204);
    expect(await store.list(null, 30)).toEqual([]);
    await store.add({ at: 2, route: "POST /v1/text", deviceId: null, transcript: "あと", timings: {} });
    expect((await store.list(null, 30)).map((e) => e.transcript)).toEqual(["あと"]);
    expect((await store.since(0, 30)).map((e) => e.transcript)).toEqual(["あと"]);
  });

  it("tells the open pages to empty themselves", async () => {
    const res = await handle(new Request(`${BASE}/dashboard/ws`, { headers: { upgrade: "websocket" } }), env, fakeDeps());
    const socket = res.webSocket!;
    const messages: { cleared?: number }[] = [];
    socket.addEventListener("message", (e) => messages.push(JSON.parse(e.data as string)));
    socket.accept();
    await handle(post({ "x-nui-dashboard": "clear" }), env, fakeDeps());
    await vi.waitFor(() => expect(messages.length).toBeGreaterThanOrEqual(2));
    expect(messages.at(-1)).toEqual({ cleared: expect.any(Number) });
    socket.close();
  });

  it("needs the header that only the page sends", async () => {
    expect((await handle(post(), env, fakeDeps())).status).toBe(400);
  });

  it("is behind Access", async () => {
    const closed = { ...env, REQUIRE_ACCESS: "true" };
    expect((await handle(post({ "x-nui-dashboard": "clear" }), closed, fakeDeps())).status).toBe(403);
  });
});

describe("the admin page", () => {
  const get = (path: string) => new Request(`${BASE}${path}`);

  it("lists cleared events too, newest first, and filters them", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    // Other tests share the store, so these have their own words and route.
    await store.add({ at: 1, route: "GET /v1/admintest", deviceId: null, transcript: "あどみんいち", timings: { llm: 3000 } });
    await store.clear();
    await store.add({ at: 2, route: "GET /v1/hear", deviceId: null, transcript: "あどみんに", choice: "ぐー", timings: {} });
    const read = async (query: string) =>
      ((await (await handle(get(`/dashboard/admin/events${query}`), env, fakeDeps())).json()) as {
        events: { transcript: string }[];
      }).events.map((e) => e.transcript);
    expect((await read("")).slice(0, 2)).toEqual(["あどみんに", "あどみんいち"]);
    expect(await read("?route=GET%20/v1/admintest")).toEqual(["あどみんいち"]);
    expect(await read(`?q=${encodeURIComponent("あどみんに")}`)).toEqual(["あどみんに"]);
  });

  it("sums up the routes", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    const route = "GET /v1/statstest";
    await store.add({ at: 1, route, deviceId: null, transcript: "a", timings: { llm: 2000 }, stage: "heard" });
    await store.add({ at: 2, route, deviceId: null, transcript: "a", timings: { llm: 4000 } });
    await store.add({ at: 3, route, deviceId: null, transcript: "b", timings: { llm: 2000 } });
    const stats = (await (await handle(get("/dashboard/admin/stats"), env, fakeDeps())).json()) as {
      routes: { route: string; count: number; llm: number }[];
    };
    // The stages count only with the whole reply.
    expect(stats.routes.find((r) => r.route === route)).toEqual(expect.objectContaining({ count: 2, llm: 3000 }));
  });

  it("deletes every event with the header of the admin page", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    await store.add({ at: 1, route: "GET /v1/live", deviceId: null, transcript: "a", timings: {} });
    const post = (headers: Record<string, string>) =>
      new Request(`${BASE}/dashboard/admin/delete`, { method: "POST", headers });
    expect((await handle(post({}), env, fakeDeps())).status).toBe(400);
    expect((await handle(post({ "x-nui-dashboard": "delete" }), env, fakeDeps())).status).toBe(204);
    expect(await store.history(null, 10, null, null)).toEqual([]);
  });

  it("serves the page behind Access", async () => {
    expect((await handle(get("/dashboard/admin"), env, fakeDeps())).status).toBe(200);
    const closed = { ...env, REQUIRE_ACCESS: "true" };
    expect((await handle(get("/dashboard/admin/events"), closed, fakeDeps())).status).toBe(403);
  });
});

describe("costs on the admin page", () => {
  it("sums the usage of each route and model, with its cost", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    const route = "GET /v1/costtest";
    const usage = [{ model: "gpt-6-luna", input: 1_000_000, cachedInput: 500_000, output: 100_000, audioSeconds: 0, calls: 0 }];
    await store.add({ at: 1, route, deviceId: null, transcript: "a", timings: {}, usage });
    await store.add({ at: 2, route, deviceId: null, transcript: "b", timings: {}, usage });
    const res = await handle(new Request(`${BASE}/dashboard/admin/stats`), env, fakeDeps());
    const stats = (await res.json()) as { usage: { route: string; input: number; cost: number }[] };
    const row = stats.usage.find((u) => u.route === route)!;
    expect(row.input).toBe(2_000_000);
    // 1M uncached at $0.10, 1M cached at $0.01, 0.2M output at $0.50.
    expect(row.cost).toBeCloseTo(0.1 + 0.01 + 0.1);
  });

  it("records what a turn used", async () => {
    const deps = fakeDeps();
    deps.usage.tokens("gpt-6.1-sol", { input_tokens: 100, output_tokens: 10 });
    await handle(postJson("/v1/text", { text: "かぞえて" }), env, deps);
    expect(deps.record).toHaveBeenCalledWith(
      expect.objectContaining({ usage: [expect.objectContaining({ model: "gpt-6.1-sol", input: 100, output: 10 })] }),
    );
  });
});

describe("recalling the recent conversation", () => {
  it("lets the LLM read the device's recent events, and marks the turn", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    await store.add({ at: Date.now(), route: "GET /v1/hear", deviceId: null, transcript: "らっこ。", choice: "らっこ", timings: {} });
    const deps = fakeDeps();
    let history = "";
    vi.mocked(deps.generator.reply).mockImplementation(async (_transcript, { recall } = {}) => {
      history = (await recall?.()) ?? "";
      return { speech: "つづきね。", skill: null, code: null, seconds: null, stop: false };
    });
    await handle(postJson("/v1/text", { text: "さっきのしりとりのつづき" }), env, deps);
    expect(history).toContain("listenで聞いた: 「らっこ。」 → らっこ");
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ recalled: true }));
  });

  it("lets the LLM look for what is over, also before it is in D1", async () => {
    const store = env.DASHBOARD.getByName("dashboard");
    const hour = 60 * 60_000;
    await store.add({ at: Date.now() - 3 * hour, route: "GET /v1/live", deviceId: null, transcript: "うらないして", speech: "だいきち。", timings: {} });
    const deps = fakeDeps();
    let found = "";
    vi.mocked(deps.generator.reply).mockImplementation(async (_transcript, { searchMemory } = {}) => {
      found = (await searchMemory?.({ words: ["うらない"], from: null, to: null })) ?? "";
      return { speech: "だいきち/だったよ。", skill: null, code: null, seconds: null, stop: false };
    });
    await handle(postJson("/v1/text", { text: "うらないしたの覚えてる？" }), env, deps);
    expect(found).toContain("相手: うらないして\nぬい: だいきち。");
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ recalled: true }));
  });

  it("does not mark a turn that did not read it", async () => {
    const deps = fakeDeps();
    await handle(postJson("/v1/text", { text: "こんにちは" }), env, deps);
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ recalled: false }));
  });
});

describe("the last turns", () => {
  it("go to the LLM with the next request", async () => {
    const deps = fakeDeps();
    await handle(postJson("/v1/text", { text: "Rubyってなに？" }), env, deps);
    // The store keeps what the route recorded: the turn above.
    await env.DASHBOARD.getByName("dashboard").add({
      at: Date.now(),
      route: "POST /v1/text",
      deviceId: null,
      transcript: "Rubyってなに？",
      speech: "るびーわ/げんごだよ。",
      timings: {},
    });
    await handle(postJson("/v1/text", { text: "最新バージョンは？" }), env, deps);
    expect(deps.generator.reply).toHaveBeenLastCalledWith(
      "最新バージョンは？",
      expect.objectContaining({ context: expect.stringContaining("相手: Rubyってなに？ / ぬい: るびーわ/げんごだよ。") }),
    );
  });
});

describe("GET /v1/rpc", () => {
  const rpcRequest = (path: string, init: RequestInit = { headers: { Upgrade: "websocket" } }) =>
    new Request(`${BASE}${path}`, init);

  it("answers ping", async () => {
    expect(await rpcExchange(fakeDeps(), ['{"id":1,"method":"ping"}'])).toEqual([{ id: 1 }]);
  });

  it("connects to the LLM while the speaker talks, and closes with the nui", async () => {
    const llmSocket = { open: vi.fn(async () => {}), close: vi.fn() };
    const deps = { ...fakeDeps(), llmSocket: llmSocket as unknown as ResponsesSocket };
    await rpcExchange(deps, ['{"id":1,"method":"ping"}']);
    expect(llmSocket.open).not.toHaveBeenCalled();
    expect(llmSocket.close).toHaveBeenCalledOnce();
    await rpcExchange(deps, ['{"id":1,"method":"talk","params":{},"stream":true}', '{"method":"end","params":{"id":1}}']);
    expect(llmSocket.open).toHaveBeenCalledOnce();
    expect(llmSocket.close).toHaveBeenCalledTimes(2);
  });

  it("answers the code's question with ask", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [
      JSON.stringify({ id: 1, method: "ask", params: { question: "「ご」ではじまることばをひとつ" } }),
    ]);
    expect(frames).toEqual([{ id: 1, result: { answer: "ごま" } }]);
    expect(deps.read.answer).toHaveBeenCalledWith("「ご」ではじまることばをひとつ");
    expect(deps.record).toHaveBeenCalledWith(
      expect.objectContaining({ route: "POST /v1/ask", rpc: true, transcript: "「ご」ではじまることばをひとつ", speech: "ごま" }),
    );
  });

  describe("web_search", () => {
    const search = (params: object) => JSON.stringify({ id: 1, method: "web_search", params });

    it("finds what the code looks up, and records it", async () => {
      const deps = fakeDeps();
      const frames = await rpcExchange(deps, [search({ question: "あしたの天気" })]);
      expect(frames).toEqual([{ id: 1, result: { items: [{ answer: "はれだよ" }] } }]);
      expect(deps.webSearch).toHaveBeenCalledWith({ question: "あしたの天気", count: 1, no_repeat: false }, []);
      expect(deps.record).toHaveBeenCalledWith(
        expect.objectContaining({ route: "web_search", rpc: true, transcript: "あしたの天気", found: [{ answer: "はれだよ" }] }),
      );
    });

    it("gives what the question found before on this nui with no_repeat", async () => {
      const store = dashboardStore(env);
      const event = { at: Date.now(), route: "web_search", deviceId: null, transcript: "くりかえさないクイズ", timings: {} };
      await store.add({ ...event, found: [{ quiz: "いち" }] });
      await store.add({ ...event, found: [{ quiz: "に" }, { quiz: "さん" }] });
      await store.add(event);
      await store.add({ ...event, deviceId: "other", found: [{ quiz: "ほかのぬい" }] });
      await store.add({ ...event, transcript: "ほかのクイズ", found: [{ quiz: "ほか" }] });
      const deps = fakeDeps();
      const params = { question: "くりかえさないクイズ", fields: { quiz: "問題" }, count: 2 };
      await rpcExchange(deps, [search({ ...params, no_repeat: true })]);
      expect(deps.webSearch).toHaveBeenLastCalledWith({ ...params, no_repeat: true }, [{ quiz: "に" }, { quiz: "さん" }, { quiz: "いち" }]);
      await rpcExchange(deps, [search(params)]);
      expect(deps.webSearch).toHaveBeenLastCalledWith({ ...params, no_repeat: false }, []);
    });

    it("finds nothing when the search fails, and records why", async () => {
      const deps = fakeDeps();
      vi.mocked(deps.webSearch).mockRejectedValue(new Error("timed out"));
      expect(await rpcExchange(deps, [search({ question: "ニュース" })])).toEqual([{ id: 1, result: { items: null } }]);
      expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ route: "web_search", error: "timed out" }));
    });

    it.each([
      { question: "" },
      { question: "a", count: 6 },
      { question: "a", fields: {} },
      { question: "a", fields: { a: "" } },
      { question: "a", fields: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, "a"])) },
    ])("refuses %j", async (params) => {
      const deps = fakeDeps();
      expect(await rpcExchange(deps, [search(params)])).toEqual([expect.objectContaining({ id: 1, error: "bad_params" })]);
      expect(deps.webSearch).not.toHaveBeenCalled();
    });
  });

  it("answers bad_params to an empty question", async () => {
    const frames = await rpcExchange(fakeDeps(), [JSON.stringify({ id: 1, method: "ask", params: { question: "" } })]);
    expect(frames).toEqual([expect.objectContaining({ id: 1, error: "bad_params" })]);
  });

  it("fixes the code with fix", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [
      JSON.stringify({ id: 1, method: "fix", params: { transcript: "かぞえて", code: "x", error: "NameError" } }),
    ]);
    expect(frames).toEqual([
      { id: 1, result: { transcript: "かぞえて", speech: "なおしたよ。", skill: null, code: "puts(2)", seconds: 1, stop: false } },
    ]);
    expect(deps.generator.fix).toHaveBeenCalledWith({ transcript: "かぞえて", code: "x", error: "NameError" });
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ route: "POST /v1/fix", rpc: true, error: "NameError" }));
  });

  it("does not give the LLM the code of the server that asks to make a skill", async () => {
    const deps = fakeDeps();
    const params = { transcript: "ひかるわざをつくって", code: confirmCode("ひかる", "p-1"), error: "RuntimeError" };
    const frames = await rpcExchange(deps, [fixCall(params)]);
    expect(frames).toEqual([
      {
        id: 1,
        result: {
          transcript: params.transcript,
          speech: "",
          skill: null,
          code: `say("${CONFIRM_FAILED}")`,
          seconds: CONFIRM_SECONDS,
          stop: false,
        },
      },
    ]);
    expect(deps.generator.fix).not.toHaveBeenCalled();
    expect(checkKana(CONFIRM_FAILED)).toEqual([]);
  });

  it("records what the code said, sent as a notification", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [
      JSON.stringify({ method: "said", params: { said: ["きみの/かち。"] } }),
      '{"id":1,"method":"ping"}',
    ]);
    expect(frames).toEqual([{ id: 1 }]);
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ route: "code say", rpc: true, said: ["きみの/かち。"] }));
  });

  it("records the skill that the code started before what it said next", async () => {
    const deps = fakeDeps();
    const started = (params: object) => JSON.stringify({ method: "skill.started", params });
    await rpcExchange(deps, [
      started({ id: "0123456789abcdef", name: "ひかる" }),
      JSON.stringify({ method: "said", params: { said: ["ひかるよ。"] } }),
      started({ id: "0123456789abcdef" }),
      started({ id: "x", name: "ひかる" }),
      '{"id":1,"method":"ping"}',
    ]);
    expect(vi.mocked(deps.record).mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({ route: "skill started", rpc: true, skill: "ひかる", skillCodeId: "0123456789abcdef" }),
      expect.objectContaining({ route: "code say", said: ["ひかるよ。"] }),
    ]);
  });

  it("records how a skill went, and keeps it with the skill", async () => {
    const deps = fakeDeps();
    const ended = (params: object) => JSON.stringify({ method: "skill.ended", params });
    const run = { id: "0123456789abcdef", name: "ひかる", result: "error", error: "divided by 0 (ZeroDivisionError)", ms: 1200 };
    await rpcExchange(deps, [ended(run), ended({ ...run, result: "great" }), ended({ ...run, ms: -1 }), '{"id":1,"method":"ping"}']);
    expect(vi.mocked(deps.skills.ran).mock.calls).toEqual([[null, run]]);
    expect(vi.mocked(deps.record).mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({ route: "skill ended", skill: "ひかる", skillCodeId: run.id, skillResult: "error", skillMs: 1200, error: run.error }),
    ]);
  });

  it("answers unknown_method", async () => {
    expect(await rpcExchange(fakeDeps(), ['{"id":1,"method":"sing"}'])).toEqual([
      { id: 1, error: "unknown_method", message: "sing" },
    ]);
  });

  it("keeps the timings and costs of each call apart", async () => {
    let made = 0;
    const deps = fakeDeps();
    const frames = await rpcExchange(
      () => {
        made += 1;
        return { ...deps, usage: new Usage() };
      },
      [
        JSON.stringify({ id: 1, method: "ask", params: { question: "ひとつめ" } }),
        JSON.stringify({ id: 3, method: "ask", params: { question: "ふたつめ" } }),
      ],
    );
    expect(frames).toHaveLength(2);
    // One for the connection and one for each call.
    expect(made).toBe(3);
    const events = vi.mocked(deps.record).mock.calls.map(([e]) => e);
    expect(events.map((e) => e.transcript)).toEqual(["ひとつめ", "ふたつめ"]);
    expect(events.every((e) => "read" in e.timings && Object.keys(e.timings).length === 1)).toBe(true);
  });

  it("refuses a version it does not speak", async () => {
    const res = await handle(rpcRequest("/v1/rpc?v=2"), env, fakeDeps());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "unsupported rpc version", supported: [1] });
    expect((await handle(rpcRequest("/v1/rpc"), env, fakeDeps())).status).toBe(400);
  });

  it("closes once the calls have sent out RPC_MAX_SUBREQUESTS requests", async () => {
    const subrequests = new Subrequests();
    const deps = fakeDeps();
    // An answer that took every request the connection may send.
    vi.mocked(deps.read.answer).mockImplementation(async () => {
      subrequests.count += Number(env.RPC_MAX_SUBREQUESTS);
      return "ごま";
    });
    const res = await handle(rpcRequest("/v1/rpc?v=1"), env, () => deps, undefined, subrequests);
    const ws = res.webSocket!;
    ws.accept();
    const received: unknown[] = [];
    ws.addEventListener("message", (e) => received.push(JSON.parse(String(e.data))));
    const closed = new Promise<CloseEvent>((resolve) => ws.addEventListener("close", resolve));
    ws.send(JSON.stringify({ id: 1, method: "ask", params: { question: "ひとつめ" } }));
    const close = await closed;
    expect(received).toEqual([{ id: 1, result: { answer: "ごま" } }]);
    expect([close.code, close.reason]).toEqual([1000, "max subrequests"]);
  });

  it("counts what the Deps send out of Cloudflare", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
    try {
      const subrequests = new Subrequests();
      await subrequests.fetch("https://example.com/a");
      await subrequests.fetch("https://example.com/b");
      expect(subrequests.count).toBe(2);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("needs a WebSocket", async () => {
    expect((await handle(rpcRequest("/v1/rpc?v=1", {}), env, fakeDeps())).status).toBe(426);
  });

  it("needs the client certificate", async () => {
    const res = await handle(rpcRequest("/v1/rpc?v=1"), { ...env, REQUIRE_MTLS: "true" }, fakeDeps());
    expect(res.status).toBe(403);
  });
});

describe("GET /v1/rpc, talk", () => {
  const talk = (params: object = {}) => JSON.stringify({ id: 1, method: "talk", params, stream: true });
  const end = (why?: string) => JSON.stringify({ method: "end", params: why ? { id: 1, why } : { id: 1 } });

  // A detector that hears the end of the speech with the first audio.
  function endsAtOnce(deps: Deps) {
    vi.mocked(deps.detectEnd).mockImplementation((_rate, ended) => ({
      append: vi.fn(() => ended()),
      finish: vi.fn(async () => null),
      hint: vi.fn(),
      words: vi.fn(() => "some" as const),
      speeches: () => [],
      close: vi.fn(),
    }));
  }

  it("replies to the streamed speech with talk.heard, talk.speech and the result", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockImplementation(async (_transcript, { onSpeech } = {}) => {
      onSpeech?.("いち。");
      return { speech: "いち。", skill: null, code: "puts(1)", seconds: 1, stop: false };
    });
    const frames = await rpcExchange(deps, [talk({ rate: 16000 }), new Uint8Array(3200), end("tap")]);
    expect(frames).toEqual([
      { method: "talk.heard", params: { id: 1, turn: expect.any(String) } },
      { method: "talk.speech", params: { id: 1, speech: "いち。" } },
      { id: 1, result: { transcript: "かぞえて", speech: "いち。", skill: null, code: "puts(1)", seconds: 1, stop: false } },
    ]);
    const wav = vi.mocked(deps.transcribe).mock.calls[0][0] as ArrayBuffer;
    expect(wav.byteLength).toBe(44 + 3200);
    expect(deps.detectEnd).toHaveBeenCalledWith(16000, expect.any(Function));
    const events = vi.mocked(deps.record).mock.calls.map(([e]) => e);
    expect(events.map((e) => [e.route, e.stage, e.rpc])).toEqual([
      ["GET /v1/live", "heard", true],
      ["GET /v1/live", "speech", true],
      ["GET /v1/live", undefined, true],
    ]);
    expect(new Set(events.map((e) => e.turn))).toEqual(new Set([(frames[0] as { params: { turn: string } }).params.turn]));
  });

  it("shows that the nui listens as soon as the call comes, until the events of the turn", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [talk(), new Uint8Array(3200), end("tap")]);
    const { turn } = (frames[0] as { params: { turn: string } }).params;
    expect(vi.mocked(deps.listening).mock.calls).toEqual([[turn, true]]);
    expect(vi.mocked(deps.listening).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deps.detectEnd).mock.invocationCallOrder[0]);
  });

  it("shows that the nui no longer listens when the turn fails", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockRejectedValue(new Error("the STT is down"));
    await rpcExchange(deps, [talk(), new Uint8Array(3200), end("tap")]);
    const [[turn]] = vi.mocked(deps.listening).mock.calls;
    expect(vi.mocked(deps.listening).mock.calls).toEqual([
      [turn, true],
      [turn, false],
    ]);
    expect(deps.record).not.toHaveBeenCalled();
  });

  it("replies even when the dashboard cannot show it", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.listening).mockRejectedValue(new Error("dashboard down"));
    const frames = await rpcExchange(deps, [talk(), new Uint8Array(3200), end("tap")]);
    expect(frames.at(-1)).toMatchObject({ id: 1, result: { speech: "いち。" } });
  });

  it("says sentences to repeat while the dashboard registers a person at the nui, and keeps the voice of each", async () => {
    const deps = fakeDeps();
    const registrations = new Registrations(env.DB);
    await registrations.start("", (await new People(env.DB).add("あおい"))!);
    const [heard, { result }] = (await rpcExchange(deps, [talk(), new Uint8Array(3200), end("tap")])) as { result: { code: string } }[];
    expect(heard).toEqual({ method: "talk.heard", params: { id: 1, turn: expect.any(String) } });
    expect(result).toEqual({ transcript: "かぞえて", speech: REPEAT_AFTER_ME, skill: null, code: repeatCode({ kept: 0, voices: 0 }), seconds: 5, stop: false });
    expect(deps.generator.reply).not.toHaveBeenCalled();

    const hearAfter = (...said: string[]) => JSON.stringify({ id: 1, method: "hear", params: { said }, stream: true });
    const hear = hearAfter(REPEAT_AFTER_ME, SENTENCES[0]);
    vi.mocked(deps.readVoice).mockResolvedValueOnce(new Float32Array(192));
    expect(await rpcExchange(deps, [hear, new Uint8Array(3200), end("tap")])).toEqual([{ id: 1, result: { transcript: "かぞえて" } }]);
    expect(deps.readVoice).toHaveBeenCalledWith(new Uint8Array(3200));
    // Too short.
    expect(await rpcExchange(deps, [hear, new Uint8Array(3200), end("tap")])).toEqual([{ id: 1, result: { transcript: "" } }]);
    expect(await registrations.all()).toMatchObject([{ kept: 1, tooShort: 1 }]);

    // The answer to another code is not a voice to keep.
    expect(await rpcExchange(deps, [hearAfter("つくっても/いい？"), new Uint8Array(3200), end("tap")])).toEqual([{ id: 1, result: { transcript: "かぞえて" } }]);
    expect(deps.readVoice).toHaveBeenCalledTimes(2);
    expect(await registrations.all()).toMatchObject([{ kept: 1, tooShort: 1 }]);

    await registrations.stop("");
    expect(await rpcExchange(deps, [hear, new Uint8Array(3200), end("tap")])).toEqual([{ id: 1, result: { transcript: "かぞえて" } }]);
    expect(deps.readVoice).toHaveBeenCalledTimes(2);
    await rpcExchange(deps, talkCall());
    expect(deps.generator.reply).toHaveBeenCalledTimes(1);
  });

  it("records how like the registered people the speaker is, without waiting for it", async () => {
    const deps = fakeDeps();
    const recorded = () => vi.mocked(deps.record).mock.calls.at(-1)![0];
    await env.DB.exec("DELETE FROM speaker_identification_people");
    await rpcExchange(deps, talkCall());
    expect(deps.readVoice).not.toHaveBeenCalled();
    expect(recorded().voiceScores).toBeUndefined();

    const registrations = new Registrations(env.DB);
    const personId = (await new People(env.DB).add("みどり"))!;
    await registrations.start("", personId);
    await registrations.startRepeating("");
    await registrations.take("", Date.now(), new Float32Array(192).fill(1));
    await registrations.stop("");
    try {
      vi.mocked(deps.readVoice).mockResolvedValueOnce(new Float32Array(192).fill(2));
      await rpcExchange(deps, talkCall());
      expect(deps.warmVoice).toHaveBeenCalledTimes(1);
      expect(recorded().voiceScores).toEqual([{ personId, score: expect.closeTo(1) }]);
      const toldOfOwner = () => vi.mocked(deps.generator.reply).mock.calls.at(-1) as unknown as [string, { fromOwner?: boolean }];
      expect(toldOfOwner()[1].fromOwner).toBe(false);
      // The LLM gets to know the owner, but not who only sounds a little alike.
      await new People(env.DB).setOwner(personId);
      vi.mocked(deps.readVoice).mockResolvedValueOnce(new Float32Array(192).fill(2));
      await rpcExchange(deps, talkCall());
      expect(toldOfOwner()[1].fromOwner).toBe(true);
      expect(recorded().fromOwner).toBe(true);
      // Also when it writes the speech again.
      vi.mocked(deps.generator.reply).mockResolvedValueOnce({ speech: "今日は晴れ", skill: null, code: null, seconds: null, stop: false });
      vi.mocked(deps.readVoice).mockResolvedValueOnce(new Float32Array(192).fill(2));
      await rpcExchange(deps, talkCall());
      expect(deps.generator.fixSpeech).toHaveBeenCalledWith(expect.objectContaining({ told: expect.objectContaining({ fromOwner: true }) }));
      vi.mocked(deps.readVoice).mockResolvedValueOnce(new Float32Array(192).fill(1, 0, 20));
      await rpcExchange(deps, talkCall());
      expect(toldOfOwner()[1].fromOwner).toBe(false);
      expect(recorded().fromOwner).toBeUndefined();
      // Too short.
      await rpcExchange(deps, talkCall());
      expect(recorded().voiceScores).toBeNull();
      // Neither a failure nor a slow answer holds the reply back.
      vi.mocked(deps.readVoice).mockRejectedValueOnce(new Error("down"));
      expect((await rpcExchange(deps, talkCall())).at(-1)).toMatchObject({ result: { speech: "いち。" } });
      expect(recorded().voiceScores).toBeUndefined();
      vi.mocked(deps.readVoice).mockReturnValueOnce(new Promise(() => {}));
      expect((await rpcExchange(deps, talkCall())).at(-1)).toMatchObject({ result: { speech: "いち。" } });
      expect(recorded().voiceScores).toBeUndefined();
    } finally {
      await new People(env.DB).delete(personId);
    }
  });

  it("sends cancel when it hears the end, and drops the audio until end", async () => {
    const deps = fakeDeps();
    endsAtOnce(deps);
    const frames = await rpcExchange(deps, [talk(), new Uint8Array(3200), new Uint8Array(3200), end("server")]);
    expect(frames[0]).toEqual({ method: "cancel", params: { id: 1 } });
    expect(frames.at(-1)).toEqual(expect.objectContaining({ id: 1, result: expect.objectContaining({ transcript: "かぞえて" }) }));
    const wav = vi.mocked(deps.transcribe).mock.calls[0][0] as ArrayBuffer;
    expect(wav.byteLength).toBe(44 + 3200);
  });

  it("says it did not hear without calling the LLM", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [talk(), end("tap")]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "", speech: NOT_HEARD, skill: null, code: null, seconds: null, stop: false } }]);
    expect(deps.generator.reply).not.toHaveBeenCalled();
  });

  it("answers failed when the reply fails", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockRejectedValue(new Error("the LLM is down"));
    const frames = await rpcExchange(deps, [talk(), new Uint8Array(3200), end("tap")]);
    expect(frames.at(-1)).toEqual({ id: 1, error: "failed", message: "the LLM is down" });
  });

  it("records what started the talk, also when nothing was heard", async () => {
    for (const audio of [[new Uint8Array(3200)], []]) {
      const deps = fakeDeps();
      await rpcExchange(deps, [talk({ started_by: "wake_word" }), ...audio, end("tap")]);
      expect(vi.mocked(deps.record).mock.lastCall?.[0]).toEqual(expect.objectContaining({ startedBy: "wake_word" }));
    }
  });

  describe("a talk that nobody seems to have meant", () => {
    const hearing = (words: "some" | "none") => {
      const deps = fakeDeps();
      vi.mocked(deps.detectEnd).mockReturnValue({
        append: vi.fn(),
        finish: vi.fn(async () => "てれびのこえ"),
        hint: vi.fn(),
        words: () => words,
        speeches: () => [],
        close: vi.fn(),
      });
      return deps;
    };
    const seconds = (n: number) => Array.from({ length: n * 10 }, () => new Uint8Array(3200));
    const silent = { transcript: "", speech: "", skill: null, code: null, seconds: null, stop: false };

    it("stops after 10 seconds without words, and says nothing", async () => {
      const deps = hearing("none");
      // The audio comes at once here, and the clock goes on by itself.
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 100));
      const frames = await rpcExchange(deps, [talk({ started_by: "tap" }), ...seconds(12)]).finally(() => clock.mockRestore());
      expect(frames).toEqual([{ method: "cancel", params: { id: 1 } }, { id: 1, result: silent }]);
      expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ transcript: "", ignored: "no_words", startedBy: "tap" }));
      expect(deps.generator.reply).not.toHaveBeenCalled();
    });

    it("ignores one of the wake word that went on to the limit, but not one of a tap", async () => {
      const waked = hearing("some");
      const frames = await rpcExchange(waked, [talk({ started_by: "wake_word" }), ...seconds(1), end("max")]);
      expect(frames.at(-1)).toEqual({ id: 1, result: silent });
      expect(waked.record).toHaveBeenCalledWith(expect.objectContaining({ transcript: "", ignored: "max", startedBy: "wake_word" }));
      const tapped = hearing("some");
      const replied = await rpcExchange(tapped, [talk({ started_by: "tap" }), ...seconds(1), end("max")]);
      expect(replied.at(-1)).toEqual(expect.objectContaining({ result: expect.objectContaining({ transcript: "てれびのこえ" }) }));
    });

    it("replies to one of the wake word that went on to the limit when a registered person talks", async () => {
      const registrations = new Registrations(env.DB);
      const personId = (await new People(env.DB).add("みどり"))!;
      await registrations.start("", personId);
      await registrations.startRepeating("");
      await registrations.take("", Date.now(), new Float32Array(192).fill(1));
      await registrations.stop("");
      const talkOf = async (readVoice: () => Promise<Float32Array | null>) => {
        const deps = hearing("some");
        vi.mocked(deps.readVoice).mockImplementationOnce(readVoice);
        const frames = await rpcExchange(deps, [talk({ started_by: "wake_word" }), ...seconds(1), end("max")]);
        return (frames.at(-1) as { result: { transcript: string } }).result.transcript;
      };
      try {
        // The scores may come later than a reply would wait for them.
        const late = () => new Promise<Float32Array>((resolve) => setTimeout(() => resolve(new Float32Array(192).fill(2)), 500));
        expect(await talkOf(late)).toBe("てれびのこえ");
        expect(await talkOf(async () => new Float32Array(192).fill(1, 0, 20))).toBe("");
        expect(await talkOf(async () => null)).toBe("");
        expect(await talkOf(() => Promise.reject(new Error("down")))).toBe("");
      } finally {
        await new People(env.DB).delete(personId);
      }
    });
  });

  it("compares the voice together with the wake word when the speech alone is not quite enough", async () => {
    // A voice at the given score from the registered one.
    const at = (score: number) => {
      const v = new Float32Array(192);
      v.set([score, Math.sqrt(1 - score ** 2)]);
      return v;
    };
    const personId = (await new People(env.DB).add("つむぎ"))!;
    const registrations = new Registrations(env.DB);
    await registrations.start("", personId);
    await registrations.startRepeating("");
    await registrations.take("", Date.now(), at(1));
    await registrations.stop("");
    await new People(env.DB).setOwner(personId);
    // 1 s of the wake word, whose end comes in one frame with the speech.
    const wakeWord = new Uint8Array(32000).fill(2);
    const speech = new Uint8Array(3200).fill(3);
    const all = joined([wakeWord, speech]);
    const sent = Array.from({ length: 12 }, (_, i) => all.subarray(i * 3000, (i + 1) * 3000));
    const say = async (voices: (Float32Array | null)[], params: object = { wake_word_bytes: 32000 }) => {
      const deps = fakeDeps();
      for (const v of voices) vi.mocked(deps.readVoice).mockResolvedValueOnce(v);
      await rpcExchange(deps, [talk(params), ...sent, end("tap")]);
      const { fromOwner = false, voiceScores } = vi.mocked(deps.record).mock.calls.at(-1)![0];
      return { deps, fromOwner, voiceScores };
    };
    try {
      const { deps, fromOwner, voiceScores } = await say([at(0.4), at(0.5)]);
      expect(fromOwner).toBe(true);
      // The record has the speech by itself.
      expect(voiceScores).toEqual([{ personId, score: expect.closeTo(0.4) }]);
      expect(vi.mocked(deps.readVoice).mock.calls).toEqual([[speech], [all]]);
      // The wake word is neither transcribed nor paid for.
      const detector = vi.mocked(deps.detectEnd).mock.results[0].value;
      expect(joined(detector.append.mock.calls.flat())).toEqual(speech);

      expect((await say([at(0.4), at(0.44)])).fromOwner).toBe(false);
      // Somebody else may talk after the owner called.
      for (const first of [at(0.34), null]) {
        const other = await say([first, at(0.9)]);
        expect(other.fromOwner).toBe(false);
        expect(other.deps.readVoice).toHaveBeenCalledTimes(1);
      }
      // Enough by itself.
      const enough = await say([at(0.46)]);
      expect(enough.fromOwner).toBe(true);
      expect(enough.deps.readVoice).toHaveBeenCalledTimes(1);
      // Without the wake word, the speech is all that came.
      const tapped = await say([at(0.4)], {});
      expect(tapped.fromOwner).toBe(false);
      expect(vi.mocked(tapped.deps.readVoice).mock.calls).toEqual([[all]]);
    } finally {
      await new People(env.DB).delete(personId);
    }
  });

  it("records the turn that a tap cut off", async () => {
    const deps = fakeDeps();
    await rpcExchange(deps, [talk({ stopped: "turn-1" }), new Uint8Array(3200), end("tap")]);
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ route: "stopped", turn: "turn-1", rpc: true }));
  });

  it("refuses a rate out of 8000 to 48000 without starting the detector", async () => {
    for (const rate of [4000, 100_000, 16000.5]) {
      const deps = fakeDeps();
      const frames = await rpcExchange(deps, [talk({ rate })]);
      expect(frames).toEqual([{ method: "cancel", params: { id: 1 } }, expect.objectContaining({ id: 1, error: "bad_params" })]);
      expect(deps.detectEnd).not.toHaveBeenCalled();
    }
  });

  it("needs the audio as a stream", async () => {
    const frames = await rpcExchange(fakeDeps(), [JSON.stringify({ id: 1, method: "talk" })]);
    expect(frames).toEqual([expect.objectContaining({ id: 1, error: "bad_params" })]);
  });

  it("keeps two talks on one socket apart", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [
      talk(),
      new Uint8Array(3200),
      end("tap"),
      JSON.stringify({ id: 3, method: "talk", stream: true }),
      new Uint8Array(3200),
      JSON.stringify({ method: "end", params: { id: 3, why: "tap" } }),
    ]);
    expect(frames.filter((f) => "result" in f).map((f) => f.id)).toEqual([1, 3]);
    const replies = vi.mocked(deps.record).mock.calls.map(([e]) => e).filter((e) => e.stage === undefined);
    expect(replies).toHaveLength(2);
    expect(replies[0].turn).not.toBe(replies[1].turn);
    expect(deps.transcribe).toHaveBeenCalledTimes(2);
  });

  it("stops the turn without a reply when the nui goes away during the audio", async () => {
    const deps = fakeDeps();
    const log = vi.spyOn(console, "log");
    const res = await handle(new Request(`${BASE}/v1/rpc?v=1`, { headers: { Upgrade: "websocket" } }), env, deps);
    const ws = res.webSocket!;
    ws.accept();
    const received: unknown[] = [];
    ws.addEventListener("message", (e) => received.push(JSON.parse(String(e.data))));
    ws.send(talk());
    ws.send(new Uint8Array(3200));
    await vi.waitFor(() => expect(deps.detectEnd).toHaveBeenCalled());
    const detector = vi.mocked(deps.detectEnd).mock.results[0].value as ReturnType<Deps["detectEnd"]>;
    await vi.waitFor(() => expect(detector.append).toHaveBeenCalled());
    ws.close(1000, "gone");
    // The turn ends as closed, and the method returns.
    await vi.waitFor(() => {
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ rpc: "talk", ended: "closed" }));
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ rpc: "talk", id: 1, totalMs: expect.any(Number) }));
    });
    log.mockRestore();
    expect(detector.close).toHaveBeenCalledTimes(1);
    expect(detector.finish).not.toHaveBeenCalled();
    expect(deps.transcribe).not.toHaveBeenCalled();
    expect(deps.generator.reply).not.toHaveBeenCalled();
    expect(deps.record).not.toHaveBeenCalled();
    // The dashboard no longer shows that the nui listens.
    expect(vi.mocked(deps.listening).mock.calls.map(([, on]) => on)).toEqual([true, false]);
    expect(received).toEqual([]);
  });
});

describe("GET /v1/rpc, think", () => {
  it("replies to what the code passed on, as a handed back turn", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [JSON.stringify({ id: 1, method: "think", params: { text: "じゃんけんがしたい" } })]);
    expect(frames).toEqual([
      { method: "talk.heard", params: { id: 1, turn: expect.any(String) } },
      { id: 1, result: { transcript: "じゃんけんがしたい", speech: "いち。", skill: null, code: "puts(1)", seconds: 1, stop: false } },
    ]);
    expect(deps.generator.reply).toHaveBeenCalledWith("じゃんけんがしたい", expect.objectContaining({ onSpeech: expect.any(Function) }));
    expect(deps.transcribe).not.toHaveBeenCalled();
    expect(vi.mocked(deps.record).mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ route: "GET /v1/live", handedBack: true, rpc: true }),
    );
  });

  it("needs a text", async () => {
    const frames = await rpcExchange(fakeDeps(), [JSON.stringify({ id: 1, method: "think", params: { text: "" } })]);
    expect(frames).toEqual([expect.objectContaining({ id: 1, error: "bad_params" })]);
  });
});

describe("GET /v1/rpc, hear", () => {
  const CHOICES = ["ぐー", "ちょき", "ぱー"];
  const hear = (params: object) => JSON.stringify({ id: 1, method: "hear", params, stream: true });
  const end = JSON.stringify({ method: "end", params: { id: 1, why: "tap" } });

  it("returns the choice that was heard", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockResolvedValue("ちょき");
    const frames = await rpcExchange(deps, [hear({ choices: CHOICES }), new Uint8Array(3200), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "ちょき", choice: "ちょき" } }]);
    expect(deps.transcribe).toHaveBeenCalledWith(expect.any(ArrayBuffer), CHOICES);
    expect(deps.record).toHaveBeenCalledWith(
      expect.objectContaining({ route: "GET /v1/hear", rpc: true, choices: CHOICES, choice: "ちょき" }),
    );
  });

  it("gives the choices to the speech recognition", async () => {
    const deps = fakeDeps();
    await rpcExchange(deps, [hear({ choices: CHOICES }), new Uint8Array(3200), end]);
    const detector = vi.mocked(deps.detectEnd).mock.results[0].value;
    expect(detector.hint).toHaveBeenCalledWith(CHOICES);
    expect(deps.transcribe).toHaveBeenCalledWith(expect.any(ArrayBuffer), CHOICES);
  });

  it("matches the words of a choice without the LLM, and asks it when they do not tell", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockResolvedValue("グー！");
    let frames = await rpcExchange(deps, [hear({ choices: CHOICES }), new Uint8Array(3200), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "グー！", choice: "ぐー" } }]);
    expect(deps.choose).not.toHaveBeenCalled();
    vi.mocked(deps.transcribe).mockResolvedValue("いしにする");
    vi.mocked(deps.choose).mockResolvedValue("ぐー");
    // The LLM gets each choice once.
    frames = await rpcExchange(deps, [hear({ choices: [...CHOICES, "ぐー"] }), new Uint8Array(3200), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "いしにする", choice: "ぐー" } }]);
    expect(deps.choose).toHaveBeenCalledWith("いしにする", CHOICES);
  });

  it("chooses nothing when nothing was heard", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [hear({ choices: CHOICES }), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "", choice: null } }]);
    expect(deps.choose).not.toHaveBeenCalled();
  });

  it("refuses an empty list of choices", async () => {
    const frames = await rpcExchange(fakeDeps(), [hear({ choices: [] })]);
    expect(frames.at(-1)).toEqual(expect.objectContaining({ id: 1, error: "bad_params" }));
  });

  it("takes a number and a word that the words tell without the LLM", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockResolvedValue("5です。");
    let frames = await rpcExchange(deps, [hear({ mode: "number" }), new Uint8Array(3200), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "5です。", number: 5 } }]);
    expect(deps.read.number).not.toHaveBeenCalled();
    vi.mocked(deps.transcribe).mockResolvedValue("リンゴ。");
    frames = await rpcExchange(deps, [hear({ mode: "word", start: "り" }), new Uint8Array(3200), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "リンゴ。", word: "りんご" } }]);
    expect(deps.read.word).not.toHaveBeenCalled();
  });

  it("reads a number", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockResolvedValue("みっつ");
    vi.mocked(deps.read.number).mockResolvedValue(3);
    const frames = await rpcExchange(deps, [hear({ mode: "number" }), new Uint8Array(3200), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "みっつ", number: 3 } }]);
  });

  it("reads a word with its start", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockResolvedValue("いんご");
    vi.mocked(deps.read.word).mockResolvedValue("りんご");
    const frames = await rpcExchange(deps, [hear({ mode: "word", start: "り" }), new Uint8Array(3200), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "いんご", word: "りんご" } }]);
    expect(deps.read.word).toHaveBeenCalledWith("いんご", "り");
  });

  it("returns only the transcript without choices or a mode", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [hear({}), new Uint8Array(3200), end]);
    expect(frames).toEqual([{ id: 1, result: { transcript: "かぞえて" } }]);
  });

  it("records what the code said before it listened, before the answer", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockResolvedValue("ぐー");
    await rpcExchange(deps, [hear({ choices: CHOICES, said: ["じゃんけん。"] }), new Uint8Array(3200), end]);
    const events = vi.mocked(deps.record).mock.calls.map(([e]) => e);
    expect(events.map((e) => e.route)).toEqual(["code say", "GET /v1/hear"]);
    expect(events[0]).toEqual(expect.objectContaining({ said: ["じゃんけん。"], usage: [] }));
  });

  it("refuses a rate out of 8000 to 48000 without starting the detector", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [hear({ rate: 1 })]);
    expect(frames).toEqual([{ method: "cancel", params: { id: 1 } }, expect.objectContaining({ id: 1, error: "bad_params" })]);
    expect(deps.detectEnd).not.toHaveBeenCalled();
  });

  it("refuses choices with a mode", async () => {
    const frames = await rpcExchange(fakeDeps(), [hear({ choices: CHOICES, mode: "number" })]);
    // The audio that the nui has begun to send is not needed.
    expect(frames).toEqual([{ method: "cancel", params: { id: 1 } }, expect.objectContaining({ id: 1, error: "bad_params" })]);
  });

  it("takes several hears on one socket", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.transcribe).mockResolvedValue("ぐー");
    const again = (id: number) => [
      JSON.stringify({ id, method: "hear", params: { choices: CHOICES }, stream: true }),
      new Uint8Array(3200),
      JSON.stringify({ method: "end", params: { id, why: "tap" } }),
    ];
    const frames = await rpcExchange(deps, [...again(1), ...again(3), ...again(5)]);
    expect(frames).toEqual([1, 3, 5].map((id) => ({ id, result: { transcript: "ぐー", choice: "ぐー" } })));
  });
});

describe("offering to make a skill", () => {
  const PROPOSED_SKILL = { name: "ミラクルライト", summary: "ミラクル♡ライトの音にあわせて光る", request: "19kHzの音を聞き分けて、その色に光る" };
  const offering = (deps: Deps, proposal: object | null = PROPOSED_SKILL, code: string | null = null) =>
    vi.mocked(deps.generator.reply).mockResolvedValue({
      speech: "みらくるらいとに/あわせて/ひかる/わざを/つくれるよ。",
      skill: null,
      code,
      seconds: null,
      stop: false,
      proposal: proposal as never,
    });
  const thinking = async (deps: Deps) => {
    const params = { text: "みらくるらいとにあわせてひかるのをおぼえて" };
    const frames = await rpcExchange(deps, [JSON.stringify({ id: 1, method: "think", params })]);
    return (frames.at(-1) as { result: Record<string, unknown> }).result;
  };

  it("keeps the proposal and replies with the code of the server that asks", async () => {
    const deps = fakeDeps();
    offering(deps);
    const logs = (["log", "info", "warn", "error"] as const).map((level) => vi.spyOn(console, level));
    const body = await thinking(deps);
    const logged = JSON.stringify(logs.map((log) => log.mock.calls));
    for (const log of logs) log.mockRestore();
    expect(deps.skillProposals.propose).toHaveBeenCalledWith(null, { ...PROPOSED_SKILL, name: "みらくるらいと" });
    expect(body).not.toHaveProperty("proposal");
    expect(body).not.toHaveProperty("proposed");
    expect(body).toMatchObject({ speech: "みらくるらいとに/あわせて/ひかる/わざを/つくれるよ。", skill: null, seconds: 5 });
    expect(body.code).toBe(
      [
        'say("みらくるらいとの/わざを/つくって/いい？")',
        'answer = listen(["いいよ","やめる"], other: true)',
        'if answer == "いいよ"',
        `  accepted = Skill.accept_proposal("${PROPOSAL}")`,
        "  if accepted",
        '    say("わかった、つくって/みるね。できたら/おしえるね。")',
        "  elsif accepted.nil?",
        '    say("ごめんね、つくり/はじめられたか/わからなかった。あとで/たしかめるね。")',
        "  else",
        '    say("ごめんね、いまわ/つくれ/ないみたい。")',
        "  end",
        'elsif answer.nil? || answer == "やめる"',
        '  say("わかった、やめて/おくね。")',
        "else",
        '  think("わざ「みらくるらいと」をつくっていいかきいたら、「#{answer}」とこたえた")',
        "end",
      ].join("\n"),
    );
    // The records, which the LLM reads back, have the name and not the id.
    const event = vi.mocked(deps.record).mock.calls.at(-1)![0];
    expect(event).toMatchObject({ proposal: "みらくるらいと", code: null });
    expect(JSON.stringify(event)).not.toContain(PROPOSAL);
    // Nor do the logs, though they keep the rest of the reply.
    expect(logged).toContain("みらくるらいと");
    expect(logged).not.toContain(PROPOSAL);
  });

  it("asks whether it may make again a skill that the nui has, by the name that the skill has", async () => {
    const deps = fakeDeps();
    offering(deps);
    vi.mocked(deps.skillProposals.propose).mockResolvedValue({ id: PROPOSAL, name: "ミラクルライト", remakes: true });
    const { code } = await thinking(deps);
    expect(code).toContain('say("みらくるらいとの/わざを/つくりなおして/いい？")');
    expect(code).toContain('think("わざ「ミラクルライト」をつくりなおしていいかきいたら、「#{answer}」とこたえた")');
    expect(vi.mocked(deps.record).mock.calls.at(-1)![0]).toMatchObject({ proposal: "ミラクルライト", code: null });
  });

  it("offers on POST /v1/text too", async () => {
    const deps = fakeDeps();
    offering(deps);
    const res = await handle(postJson("/v1/text", { text: "おぼえて" }), env, deps);
    expect(deps.skillProposals.propose).toHaveBeenCalled();
    expect(((await res.json()) as { code: string }).code).toContain(`Skill.accept_proposal("${PROPOSAL}")`);
  });

  it("has the LLM write again a proposal that cannot be kept, and keeps the speech", async () => {
    const deps = fakeDeps();
    const long = "あ".repeat(4001);
    offering(deps, { ...PROPOSED_SKILL, name: "ミラクル ライト", request: long });
    vi.mocked(deps.generator.fixProposal).mockResolvedValue({ speech: "ちがうせりふ。", skill: null, code: null, seconds: null, stop: false, proposal: PROPOSED_SKILL });
    const body = await thinking(deps);
    expect(deps.generator.fixProposal).toHaveBeenCalledWith({
      transcript: expect.any(String),
      speech: "みらくるらいとに/あわせて/ひかる/わざを/つくれるよ。",
      proposal: { ...PROPOSED_SKILL, name: "ミラクル ライト", request: long },
      problems: [expect.stringContaining("name"), expect.stringContaining("request")],
    });
    expect(deps.skillProposals.propose).toHaveBeenCalledWith(null, { ...PROPOSED_SKILL, name: "みらくるらいと" });
    expect(body).toMatchObject({ speech: "みらくるらいとに/あわせて/ひかる/わざを/つくれるよ。", seconds: 5 });
  });

  it("drops a proposal that the LLM could not write so that it can be kept", async () => {
    const deps = fakeDeps();
    offering(deps, { ...PROPOSED_SKILL, summary: "ひかる\nおと" });
    expect(await thinking(deps)).toMatchObject({ speech: "みらくるらいとに/あわせて/ひかる/わざを/つくれるよ。", code: null });
    expect(deps.generator.fixProposal).toHaveBeenCalledTimes(1);
    expect(deps.skillProposals.propose).not.toHaveBeenCalled();
  });

  it("says that the nui is making another skill", async () => {
    const deps = fakeDeps();
    offering(deps);
    vi.mocked(deps.skillProposals.propose).mockResolvedValue({ busy: true });
    expect(await thinking(deps)).toMatchObject({ code: 'say("いまわ/ほかの/わざを/つくって/いるよ。")' });
  });

  it("replies without the offer when the store fails", async () => {
    const deps = fakeDeps();
    offering(deps);
    vi.mocked(deps.skillProposals.propose).mockRejectedValue(new Error("D1 is down"));
    expect(await thinking(deps)).toMatchObject({ speech: "みらくるらいとに/あわせて/ひかる/わざを/つくれるよ。", code: null });
  });

  it("has the LLM write again a code that calls Skill.accept_proposal", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue({
      speech: "いいよ。",
      skill: null,
      code: `Skill.accept_proposal("${PROPOSAL}")`,
      seconds: 1,
      stop: false,
    });
    const res = await handle(postJson("/v1/text", { text: "つくって" }), env, deps);
    expect(deps.generator.fix).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("accept_proposal") }));
    expect(await res.json()).toMatchObject({ code: "puts(2)" });
  });

  it("does not offer from a fixed code", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.fix).mockResolvedValue({ speech: "なおしたよ。", skill: null, code: null, seconds: null, stop: false, proposal: PROPOSED_SKILL });
    const [{ result }] = await rpcExchange(deps, [fixCall({ transcript: "ひかって", code: "x", error: "NameError" })]);
    expect(result).not.toHaveProperty("proposal");
    expect(deps.skillProposals.propose).not.toHaveBeenCalled();
  });
});

describe("deleting a skill", () => {
  const skill = { name: "ひかる" } as SkillWithVersion;
  const asked = (deps: Deps, name = "ひかる", speech = "ひかるの/わざだね。") =>
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech, skill: null, code: null, seconds: null, stop: false, delete_skill: name });
  const thinking = async (deps: Deps) => {
    const frames = await rpcExchange(deps, [JSON.stringify({ id: 1, method: "think", params: { text: "このわざけして" } })]);
    return (frames.at(-1) as { result: Record<string, unknown> }).result;
  };

  it("replies with the code of the server that asks, and deletes nothing yet", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skills.get).mockResolvedValue(skill);
    asked(deps);
    const body = await thinking(deps);
    expect(body).toMatchObject({ speech: "ひかるの/わざだね。", skill: null, code: confirmDeleteCode("ひかる"), seconds: CONFIRM_SECONDS });
    expect(body).not.toHaveProperty("delete_skill");
    expect(deps.skills.remove).not.toHaveBeenCalled();
  });

  it("keeps what to delete when the LLM writes the speech again", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skills.get).mockResolvedValue(skill);
    asked(deps, "ひかる", "光るのわざだね");
    expect(await thinking(deps)).toMatchObject({ speech: "かきなおしたよ。", code: confirmDeleteCode("ひかる") });
  });

  it("says so when the nui has no such skill", async () => {
    const deps = fakeDeps();
    asked(deps, "ないわざ");
    expect(await thinking(deps)).toMatchObject({ code: 'say("その/なまえの/わざわ、ないみたい。")' });
  });

  it("deletes the skill that the code of the server names", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skills.remove).mockResolvedValueOnce(true);
    const call = (id: number, params: object) => JSON.stringify({ id, method: "skill.delete", params });
    expect(await rpcExchange(deps, [call(1, { name: "ひかる" })])).toEqual([{ id: 1, result: { deleted: true } }]);
    expect(deps.skills.remove).toHaveBeenCalledExactlyOnceWith(null, "ひかる");
    expect(await rpcExchange(deps, [call(1, { name: "ひかる" })])).toEqual([{ id: 1, result: { deleted: false } }]);
    expect(await rpcExchange(deps, [call(1, {})])).toEqual([expect.objectContaining({ id: 1, error: "bad_params" })]);
  });

  it("lets only the code of the server call Skill.delete", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.generator.reply).mockResolvedValue({ speech: "けすね。", skill: null, code: 'Skill.delete("ひかる")', seconds: 1, stop: false });
    const res = await handle(postJson("/v1/text", { text: "けして" }), env, deps);
    expect(deps.generator.fix).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("Skill.delete") }));
    expect(await res.json()).toMatchObject({ code: "puts(2)" });
    // Nor does the LLM fix the code of the server, when that failed on the nui.
    vi.mocked(deps.generator.fix).mockClear();
    const [{ result }] = await rpcExchange(deps, [fixCall({ transcript: "けして", code: confirmDeleteCode("ひかる"), error: "RuntimeError" })]);
    expect(result).toMatchObject({ code: `say("${CONFIRM_FAILED}")` });
    expect(deps.generator.fix).not.toHaveBeenCalled();
  });
});

describe("accepting a proposal", () => {
  const accept = (params: object) => JSON.stringify({ id: 1, method: "skill.accept_proposal", params });

  it("starts the coding job, without the LLM", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillProposals.accept).mockResolvedValue({ accepted: true, skillCodingJobId: "job", name: "みらくるらいと" });
    const frames = await rpcExchange(deps, [accept({ id: PROPOSAL })]);
    expect(frames).toEqual([{ id: 1, result: { accepted: true } }]);
    expect(deps.skillProposals.accept).toHaveBeenCalledWith(null, PROPOSAL);
    // The page follows the job by its id; the id of the proposal is in no record.
    expect(deps.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ route: "skill coding job", skill: "みらくるらいと", skillCodingJobId: "job" }),
    );
    expect(JSON.stringify(vi.mocked(deps.record).mock.calls)).not.toContain(PROPOSAL);
    expect(deps.generator.reply).not.toHaveBeenCalled();
  });

  it("starts the job and records it, also when the nui goes away before the answer", async () => {
    const deps = fakeDeps();
    let accepted!: (result: AcceptResult) => void;
    vi.mocked(deps.skillProposals.accept).mockReturnValue(new Promise((resolve) => (accepted = resolve)));
    const ctx = createExecutionContext();
    const waitUntil = vi.spyOn(ctx, "waitUntil");
    const res = await handle(new Request(`${BASE}/v1/rpc?v=1`, { headers: { Upgrade: "websocket" } }), env, deps, ctx);
    const ws = res.webSocket!;
    ws.accept();
    const before = waitUntil.mock.calls.length;
    ws.send(accept({ id: PROPOSAL }));
    await vi.waitFor(() => expect(deps.skillProposals.accept).toHaveBeenCalled());
    // The runtime cancels what waitUntil does not hold once the socket closed.
    expect(waitUntil).toHaveBeenCalledTimes(before + 1);
    ws.close(1000, "gone");
    accepted({ accepted: true, skillCodingJobId: "job", name: "ひかる" });
    await waitOnExecutionContext(ctx);
    expect(deps.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ route: "skill coding job", skillCodingJobId: "job" }));
  });

  it("records the job once when the nui lost the answer and calls again", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillProposals.accept).mockResolvedValue({ accepted: true, skillCodingJobId: "job", name: "ひかる", again: true });
    expect(await rpcExchange(deps, [accept({ id: PROPOSAL })])).toEqual([{ id: 1, result: { accepted: true } }]);
    expect(deps.record).not.toHaveBeenCalled();
  });

  it("answers false when the coding job did not start", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [accept({ id: PROPOSAL })]);
    expect(frames).toEqual([{ id: 1, result: { accepted: false } }]);
    expect(deps.record).not.toHaveBeenCalled();
  });

  it("answers bad_params without an id", async () => {
    const deps = fakeDeps();
    const frames = await rpcExchange(deps, [accept({})]);
    expect(frames).toEqual([expect.objectContaining({ id: 1, error: "bad_params" })]);
    expect(deps.skillProposals.accept).not.toHaveBeenCalled();
  });
});

describe("checking a proposal whose answer the nui did not hear", () => {
  const check = JSON.stringify({ id: 1, method: "skill.check_proposal", params: { id: PROPOSAL } });
  const answer = async (deps: Deps) => (await rpcExchange(deps, [check])).at(-1);

  it("says that the server makes the skill, and records a job that it starts only now", async () => {
    const speech = "ひかるの/わざ、つくり/はじめたよ。できたら/おしえるね。";
    for (const again of [undefined, true] as const) {
      const deps = fakeDeps();
      vi.mocked(deps.skillProposals.check).mockResolvedValue({ accepted: true, skillCodingJobId: "job", name: "ひかる", ...(again && { again }) });
      expect(await answer(deps)).toEqual({ id: 1, result: { speech, working: true } });
      expect(deps.skillProposals.check).toHaveBeenCalledWith(null, PROPOSAL);
      const recorded = vi.mocked(deps.record).mock.calls.map(([event]) => event);
      expect(recorded.filter((e) => e.route === "skill coding job")).toHaveLength(again ? 0 : 1);
      expect(recorded).toContainEqual(expect.objectContaining({ route: "code say", said: [speech] }));
      expect(JSON.stringify(recorded)).not.toContain(PROPOSAL);
    }
  });

  it("says that the server does not make it", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillProposals.check).mockResolvedValue({ accepted: false, why: "busy", name: "ヒカル", over: false });
    expect(await answer(deps)).toEqual({
      id: 1,
      result: { speech: "ひかるの/わざわ、つくれて/ないみたい。もういちど/たのんでね。", working: false },
    });
    // Without a name when there is no such proposal.
    expect(await answer(fakeDeps())).toMatchObject({ result: { speech: "さっきの/わざわ、つくれて/ないみたい。もういちど/たのんでね。" } });
  });

  it("leaves a job that is over to its notice", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillProposals.check).mockResolvedValue({ accepted: false, why: "not_found", name: "ひかる", over: true });
    expect(await answer(deps)).toEqual({ id: 1, result: { speech: null, working: false } });
    expect(deps.record).not.toHaveBeenCalled();
  });
});

// The job that makes a skill for the nui now.
const MAKING: OpenSkillCodingJob = { name: "ひかる", state: "running", remakes: false, createdAt: 0 };

describe("asking for the news of the job", () => {
  const ask = JSON.stringify({ id: 1, method: "skill.coding_job_news", params: {} });
  const WAITING: OpenSkillCodingJob = { ...MAKING, state: "waiting_owner" };
  const QUESTION = {
    name: "くいず",
    question: { id: "q-1", question: "なんもん/だす？", choices: ["さんもん", "ごもん"], asked: 0, answer: null },
  };

  it("gives the notice, marks it sent and records it, without the LLM", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue([{ id: "n1", text: "ひかるの/わざが/できたよ。" }]);
    const frames = await rpcExchange(deps, [ask]);
    expect(frames).toEqual([{ id: 1, result: { speech: "ひかるの/わざが/できたよ。", code: null, seconds: null, working: false } }]);
    expect(deps.skillCodingJobNotices.sent).toHaveBeenCalledExactlyOnceWith(["n1"]);
    expect(deps.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ route: "code say", said: ["ひかるの/わざが/できたよ。"] }),
    );
    expect(deps.generator.reply).not.toHaveBeenCalled();
    expect(deps.skillCodingJobQuestions.next).not.toHaveBeenCalled();
  });

  it("says that the job goes on, and records nothing", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.open).mockResolvedValue(MAKING);
    expect(await rpcExchange(deps, [ask])).toEqual([{ id: 1, result: { speech: null, code: null, seconds: null, working: true } }]);
    expect(deps.skillCodingJobNotices.sent).not.toHaveBeenCalled();
    expect(deps.record).not.toHaveBeenCalled();
  });

  it("asks whether the job goes on before it reads the notices, so that none is missed", async () => {
    const deps = fakeDeps();
    await rpcExchange(deps, [ask]);
    const [open] = vi.mocked(deps.skillCodingJobNotices.open).mock.invocationCallOrder;
    const [unread] = vi.mocked(deps.skillCodingJobNotices.unread).mock.invocationCallOrder;
    expect(open).toBeLessThan(unread);
  });

  it("gives the code that asks, and counts it as asked", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.open).mockResolvedValue(WAITING);
    vi.mocked(deps.skillCodingJobQuestions.next).mockResolvedValue(QUESTION);
    const [{ result }] = (await rpcExchange(deps, [ask])) as { result: { code: string } }[];
    expect(result).toMatchObject({ speech: null, seconds: 5, working: true });
    expect(result.code).toContain('Skill.answer_question("q-1", answer)');
    expect(deps.skillCodingJobQuestions.asked).toHaveBeenCalledExactlyOnceWith("q-1");
  });

  it("gives no code when there is nothing to ask now, or the job does not wait", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.open).mockResolvedValue(WAITING);
    expect(await rpcExchange(deps, [ask])).toEqual([{ id: 1, result: { speech: null, code: null, seconds: null, working: true } }]);
    vi.mocked(deps.skillCodingJobNotices.open).mockResolvedValue(MAKING);
    vi.mocked(deps.skillCodingJobQuestions.next).mockResolvedValue(QUESTION);
    expect(await rpcExchange(deps, [ask])).toEqual([{ id: 1, result: { speech: null, code: null, seconds: null, working: true } }]);
    expect(deps.skillCodingJobQuestions.asked).not.toHaveBeenCalled();
  });

  it("takes the answer, or that there was none", async () => {
    const answer = (params: object) => JSON.stringify({ id: 1, method: "skill.answer_question", params });
    const deps = fakeDeps();
    expect(await rpcExchange(deps, [answer({ id: "q-1", answer: "ごもん" })])).toEqual([{ id: 1, result: { accepted: true } }]);
    expect(deps.skillCodingJobQuestions.answer).toHaveBeenLastCalledWith(null, "q-1", "ごもん");
    vi.mocked(deps.skillCodingJobQuestions.answer).mockResolvedValue(false);
    expect(await rpcExchange(deps, [answer({ id: "q-1", answer: null })])).toEqual([{ id: 1, result: { accepted: false } }]);
    expect(await rpcExchange(deps, [answer({ id: "", answer: "x" })])).toMatchObject([{ id: 1, error: "bad_params" }]);
  });
});

describe("a reply while a skill is made", () => {
  it("tells the LLM of the nui's job", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.open).mockResolvedValue(MAKING);
    expect((await handle(postJson("/v1/text", { text: "もうできた？" }), env, deps)).status).toBe(200);
    expect(deps.skillCodingJobNotices.open).toHaveBeenCalledWith(null);
    expect(deps.generator.reply).toHaveBeenCalledWith("もうできた？", expect.objectContaining({ making: MAKING }));
  });

  it("replies without it when the job cannot be read", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.open).mockRejectedValue(new Error("D1"));
    expect((await handle(postJson("/v1/text", { text: "やあ" }), env, deps)).status).toBe(200);
    expect(deps.generator.reply).toHaveBeenCalledWith("やあ", expect.objectContaining({ making: null }));
  });
});

describe("telling the notices of the jobs", () => {
  const NOTICE = { id: "n1", text: "ひかるの/わざが/できたよ。" };

  it("puts the nui's unread notices before the speech, and marks them sent with the response", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue([NOTICE]);
    const res = await handle(postJson("/v1/text", { text: "こんにちは" }), env, deps);
    const body = await res.json();
    expect(body).toMatchObject({ speech: "ひかるの/わざが/できたよ。いち。" });
    expect(body).not.toHaveProperty("notices");
    expect(deps.skillCodingJobNotices.unread).toHaveBeenCalledWith(null);
    expect(deps.skillCodingJobNotices.sent).toHaveBeenCalledWith(["n1"]);
    // The records have what the nui said.
    expect(vi.mocked(deps.record).mock.calls.at(-1)![0]).toMatchObject({ speech: "ひかるの/わざが/できたよ。いち。" });
  });

  it("puts them before the speech that goes out early too", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue([NOTICE]);
    vi.mocked(deps.generator.reply).mockImplementation(async (_t, options) => {
      options?.onSpeech?.("いち。");
      return { speech: "いち。", skill: null, code: null, seconds: null, stop: false };
    });
    const early = vi.fn();
    const reply = await respond("こんにちは", deps, { deviceId: "nunui-1", onSpeech: early });
    expect(early).toHaveBeenCalledWith("ひかるの/わざが/できたよ。いち。", ["n1"]);
    expect(reply).toMatchObject({ speech: "ひかるの/わざが/できたよ。いち。", notices: ["n1"] });
    // What sends the reply marks them.
    expect(deps.skillCodingJobNotices.sent).not.toHaveBeenCalled();
  });

  it("tells only the notices that fit in what the nui says at once, and keeps the others", async () => {
    const deps = fakeDeps();
    // 3 bytes a kana: the speech and the first two notices are 650 bytes, the
    // third one 600 more.
    const long = `${"あ".repeat(99)}。`;
    const notices = [NOTICE, { id: "n2", text: long }, { id: "n3", text: "う".repeat(200) }];
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue(notices);
    vi.mocked(deps.generator.reply).mockImplementation(async (_t, options) => {
      options?.onSpeech?.(long);
      return { speech: long, skill: null, code: null, seconds: null, stop: false };
    });
    const early = vi.fn();
    const reply = await respond("こんにちは", deps, { deviceId: "nunui-1", onSpeech: early });
    const told = NOTICE.text + long + long;
    expect(new TextEncoder().encode(told).length).toBeLessThanOrEqual(MAX_SPEECH_BYTES);
    expect(early).toHaveBeenCalledWith(told, ["n1", "n2"]);
    expect(reply).toMatchObject({ speech: told, notices: ["n1", "n2"] });
  });

  it("marks them sent once talk.speech or the result went out on ぬいRPC", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue([NOTICE]);
    const frames = await rpcExchange(deps, [JSON.stringify({ id: 1, method: "think", params: { text: "かぞえて" } })]);
    expect(frames.at(-1)).toMatchObject({ id: 1, result: { speech: "ひかるの/わざが/できたよ。いち。" } });
    expect(deps.skillCodingJobNotices.sent).toHaveBeenCalledWith(["n1"]);

    const early = fakeDeps();
    vi.mocked(early.skillCodingJobNotices.unread).mockResolvedValue([NOTICE]);
    vi.mocked(early.generator.reply).mockImplementation(async (_t, options) => {
      options?.onSpeech?.("いち。");
      // The result does not come: talk.speech told the notice already.
      throw new Error("the LLM is down");
    });
    const failed = await rpcExchange(early, [JSON.stringify({ id: 1, method: "think", params: { text: "かぞえて" } })]);
    expect(failed).toContainEqual({ method: "talk.speech", params: { id: 1, speech: "ひかるの/わざが/できたよ。いち。" } });
    expect(early.skillCodingJobNotices.sent).toHaveBeenCalledWith(["n1"]);
  });

  it("marks them sent once, when the speech went out early and the result too", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue([NOTICE]);
    vi.mocked(deps.generator.reply).mockImplementation(async (_t, options) => {
      options?.onSpeech?.("いち。");
      return { speech: "いち。", skill: null, code: null, seconds: null, stop: false };
    });
    const frames = await rpcExchange(deps, [JSON.stringify({ id: 1, method: "think", params: { text: "かぞえて" } })]);
    expect(frames).toContainEqual({ method: "talk.speech", params: { id: 1, speech: "ひかるの/わざが/できたよ。いち。" } });
    expect(frames.at(-1)).toMatchObject({ id: 1, result: { speech: "ひかるの/わざが/できたよ。いち。" } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(deps.skillCodingJobNotices.sent).toHaveBeenCalledTimes(1);
    expect(deps.skillCodingJobNotices.sent).toHaveBeenCalledWith(["n1"]);
  });

  it("marks a notice of one reply once, and again only after the marking failed", async () => {
    const deps = fakeDeps();
    const c = { deps, ctx: undefined } as unknown as RouteContext;
    let fail!: (e: Error) => void;
    vi.mocked(deps.skillCodingJobNotices.sent).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    const told = new SentSkillCodingJobNotices(c);
    told.mark(["n1"]);
    // Marked while the first marking goes on: it waits for that.
    told.mark(["n1", "n2"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(deps.skillCodingJobNotices.sent).mock.calls).toEqual([[["n1"]], [["n2"]]]);
    fail(new Error("D1 down"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(deps.skillCodingJobNotices.sent).mock.calls).toEqual([[["n1"]], [["n2"]], [["n1"]]]);
    // Once marked, no more.
    told.mark(["n1", "n2"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.skillCodingJobNotices.sent).toHaveBeenCalledTimes(3);
  });

  it("does not mark them sent when the connection closed before the result, with no speech sent early", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue([NOTICE]);
    let closed!: () => void;
    const replied = new Promise<void>((resolve) => {
      closed = resolve;
    });
    vi.mocked(deps.generator.reply).mockImplementation(async () => {
      await replied;
      return { speech: "いち。", skill: null, code: null, seconds: null, stop: false };
    });
    const res = await handle(new Request(`${BASE}/v1/rpc?v=1`, { headers: { Upgrade: "websocket" } }), env, deps);
    const ws = res.webSocket!;
    ws.accept();
    const frames: unknown[] = [];
    const heard = new Promise<void>((resolve) =>
      ws.addEventListener("message", (e) => {
        frames.push(JSON.parse(String(e.data)));
        resolve();
      }),
    );
    ws.send(JSON.stringify({ id: 1, method: "think", params: { text: "かぞえて" } }));
    await heard;
    ws.close(1000, "gone");
    await new Promise((resolve) => setTimeout(resolve, 10));
    closed();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(frames).toEqual([{ method: "talk.heard", params: { id: 1, turn: expect.any(String) } }]);
    expect(deps.skillCodingJobNotices.sent).not.toHaveBeenCalled();
  });

  it("does not mark them sent when the connection had closed before the speech went out early", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue([NOTICE]);
    const res = await handle(new Request(`${BASE}/v1/rpc?v=1`, { headers: { Upgrade: "websocket" } }), env, deps);
    const ws = res.webSocket!;
    ws.accept();
    vi.mocked(deps.generator.reply).mockImplementation(async (_t, options) => {
      ws.close(1000, "gone");
      await new Promise((resolve) => setTimeout(resolve, 10));
      options?.onSpeech?.("いち。");
      return { speech: "いち。", skill: null, code: null, seconds: null, stop: false };
    });
    ws.send(JSON.stringify({ id: 1, method: "think", params: { text: "かぞえて" } }));
    // The reply may start late on a busy machine; what it does after it is done
    // gets the 50 ms.
    await vi.waitFor(() => expect(vi.mocked(deps.generator.reply).mock.settledResults[0]?.type).toBe("fulfilled"), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(deps.skillCodingJobNotices.sent).not.toHaveBeenCalled();
  });

  it("replies as before when the notices cannot be read or marked", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.skillCodingJobNotices.unread).mockRejectedValue(new Error("D1 down"));
    expect((await respond("こんにちは", deps, { deviceId: "nunui-1" })).speech).toBe("いち。");
    vi.mocked(deps.skillCodingJobNotices.unread).mockResolvedValue([NOTICE]);
    vi.mocked(deps.skillCodingJobNotices.sent).mockRejectedValue(new Error("D1 down"));
    const res = await handle(postJson("/v1/text", { text: "こんにちは" }), env, deps);
    expect(await res.json()).toMatchObject({ speech: "ひかるの/わざが/できたよ。いち。" });
  });

  it("tells none without a nui", async () => {
    const deps = fakeDeps();
    await respond("こんにちは", deps);
    expect(deps.skillCodingJobNotices.unread).not.toHaveBeenCalled();
  });
});
