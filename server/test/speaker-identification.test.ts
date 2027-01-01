import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { speakerIdentificationReader } from "../src/clients/speaker-identification";
import type { RouteContext } from "../src/controllers/context";
import { registersHere, repeatsHere, replyToRepeated, replyWithSentences } from "../src/controllers/register-voice";
import type { Deps } from "../src/deps";
import { handle } from "../src/index";
import { Timings } from "../src/timing";
import { Usage } from "../src/usage";
import { People, type Person } from "../src/models/speaker-identification/people";
import { type Registration, REGISTRATION_MS, REGISTRATION_UTTERANCES, Registrations } from "../src/models/speaker-identification/registrations";
import { OWNER_SCORE, Voices } from "../src/models/speaker-identification/voices";
import { dashboardStore } from "../src/models/conversation/store";
import { checkKana } from "../src/aquestalk/check";
import { runInSimulator } from "../src/clients/simulator/simulator";
import { AGAIN, NOT_REPEATED, REPEAT_AFTER_ME, REPEATED, repeatCode, SENTENCES } from "../src/views/speaker-identification";
import "./tables";

const BASE = "http://nui.test/dashboard/speaker-identification";
const deps = {} as Deps;
const people = new People(env.DB);
const registrations = new Registrations(env.DB);
// Starts a registration whose sentences the nui says.
async function startRepeating(nuiId: string, personId: number) {
  await registrations.start(nuiId, personId);
  await registrations.startRepeating(nuiId);
}
const voice = (value = 1) => new Float32Array(192).fill(value);

// The voices kept of a person, by their first number.
async function voicesOf(personId: number): Promise<number[]> {
  const { results } = await env.DB.prepare("SELECT voice FROM speaker_identification_voices WHERE person_id = ? ORDER BY id")
    .bind(personId)
    .all<{ voice: number[] }>();
  return results.map((r) => new Float32Array(new Uint8Array(r.voice).buffer)[0]);
}

beforeEach(async () => {
  await env.DB.exec("DELETE FROM speaker_identification_people");
});

describe("Registrations", () => {
  it("keeps the voices of a person until there are enough", async () => {
    const id = (await people.add("あおい"))!;
    expect(await registrations.start("nui-1", id)).toBe(true);
    // Not before the nui says the sentences: it may be the answer to another code.
    expect(await registrations.open("nui-1")).toBe(true);
    expect(await registrations.take("nui-1", Date.now(), voice())).toBe(false);
    expect(await registrations.all()).toMatchObject([{ repeating: false }]);
    expect(await registrations.startRepeating("nui-1")).toEqual({ kept: 0, voices: 0 });
    for (let i = 1; i < REGISTRATION_UTTERANCES; i++) expect(await registrations.take("nui-1", Date.now(), voice(i))).toBe(true);
    expect(await registrations.all()).toEqual([
      { nuiId: "nui-1", personId: id, name: "あおい", kept: REGISTRATION_UTTERANCES - 1, needed: REGISTRATION_UTTERANCES, tooShort: 0, repeating: true },
    ]);
    expect(await registrations.startRepeating("nui-1")).toEqual({ kept: REGISTRATION_UTTERANCES - 1, voices: REGISTRATION_UTTERANCES - 1 });
    // Two at the same time do not make one too many.
    const last = await Promise.all([8, 9].map((v) => registrations.take("nui-1", Date.now(), voice(v))));
    expect(last.filter((kept) => kept)).toHaveLength(1);
    expect(await registrations.all()).toEqual([]);
    expect(await registrations.takes("nui-1", Date.now())).toBe(false);
    expect(await registrations.open("nui-1")).toBe(false);
    expect(await registrations.startRepeating("nui-1")).toBeNull();
    expect((await voicesOf(id)).length).toBe(REGISTRATION_UTTERANCES);
    // More of the voice goes on after those that there are.
    await registrations.start("nui-2", id);
    expect(await registrations.startRepeating("nui-2")).toEqual({ kept: 0, voices: REGISTRATION_UTTERANCES });
    await registrations.stop("nui-2");
    expect((await voicesOf(id)).slice(0, 4)).toEqual([1, 2, 3, 4]);
    expect(await people.all()).toMatchObject([{ id, name: "あおい", voices: REGISTRATION_UTTERANCES }]);
  });

  it("counts the utterances that were too short", async () => {
    const id = (await people.add("あおい"))!;
    await startRepeating("nui-1", id);
    expect(await registrations.take("nui-1", Date.now(), null)).toBe(true);
    expect(await registrations.all()).toMatchObject([{ kept: 0, tooShort: 1 }]);
    expect(await voicesOf(id)).toEqual([]);
  });

  it("takes only what is said to its nui, once it says the sentences and before it is forgotten", async () => {
    const id = (await people.add("あおい"))!;
    await startRepeating("", id);
    // Both at one time, so that the ends are exact.
    await env.DB.prepare("UPDATE speaker_identification_registrations SET repeating_at = started_at").run();
    const { started_at: started } = (await env.DB.prepare("SELECT started_at FROM speaker_identification_registrations").first<{ started_at: number }>())!;
    // A nui without a client certificate.
    expect(await registrations.takes(null, started)).toBe(true);
    expect(await registrations.takes("nui-1", started)).toBe(false);
    for (const began of [started - 1, started + REGISTRATION_MS]) {
      expect(await registrations.takes(null, began)).toBe(false);
      expect(await registrations.take(null, began, voice())).toBe(false);
      expect(await registrations.take(null, began, null)).toBe(false);
    }
    expect(await voicesOf(id)).toEqual([]);
    await env.DB.prepare("UPDATE speaker_identification_registrations SET started_at = started_at - ?").bind(REGISTRATION_MS).run();
    expect(await registrations.all()).toEqual([]);
    expect(await registrations.open("")).toBe(false);
    expect(await registrations.startRepeating("")).toBeNull();
  });

  it("registers one person at a time at a nui", async () => {
    const [first, second] = [(await people.add("あおい"))!, (await people.add("ひなた"))!];
    await startRepeating("nui-1", first);
    await registrations.take("nui-1", Date.now(), voice(1));
    await startRepeating("nui-1", second);
    expect(await registrations.all()).toMatchObject([{ personId: second, kept: 0 }]);
    await registrations.take("nui-1", Date.now(), voice(2));
    expect(await voicesOf(first)).toEqual([1]);
    expect(await voicesOf(second)).toEqual([2]);
  });

  it("does not start for a person who is not there", async () => {
    expect(await registrations.start("nui-1", 999_999)).toBe(false);
    expect(await registrations.all()).toEqual([]);
  });
});

describe("the code that says the sentences", () => {
  it("says only what the chip reads", () => {
    for (const line of [...SENTENCES, REPEAT_AFTER_ME, AGAIN, REPEATED, NOT_REPEATED]) expect(checkKana(line)).toEqual([]);
  });

  const said = async (kept: number, voices: number, listen: (string | null)[]) => {
    const result = await runInSimulator(env, repeatCode({ kept, voices }), { listen });
    expect(result.ok).toBe(true);
    return result.events.filter((e) => e.call === "say").map((e) => e.args[0]);
  };

  it("goes through the sentences, and says one again when it was not heard", async () => {
    const [a, b, c, d, e] = SENTENCES;
    expect(await said(0, 0, ["あ", null, "あ", "あ", "あ", "あ"])).toEqual([a, b, AGAIN, b, c, d, e, REPEATED]);
    // Goes on after those that were kept before.
    expect(await said(3, 3, ["あ", "あ"])).toEqual([d, e, REPEATED]);
    // More of the voice has the other sentences, and then the first ones again.
    const all = Array(5).fill("あ");
    expect(await said(0, 5, all)).toEqual([...SENTENCES.slice(5, 10), REPEATED]);
    expect(await said(0, 10, all)).toEqual([a, b, c, d, e, REPEATED]);
  });

  it("gives up when nobody repeats", async () => {
    const [a] = SENTENCES;
    expect(await said(0, 0, [])).toEqual([a, AGAIN, a, AGAIN, a, NOT_REPEATED]);
  });
});

describe("registering at the nui", () => {
  // 0.5 s of PCM whose first sample is `value`.
  const speech = (value: number) => {
    const pcm = new Uint8Array(16000);
    pcm[0] = value;
    return pcm;
  };
  const context = (readVoice: Deps["readVoice"]) =>
    ({ env, deps: { readVoice, record: vi.fn(async () => {}), usage: new Usage() }, timings: new Timings(), deviceId: "nui-1", route: "test" }) as unknown as RouteContext;
  const say = (pcm: Uint8Array, readVoice: Deps["readVoice"], rate = 16000) =>
    replyToRepeated(context(readVoice), "はい", pcm, rate, Date.now());

  it("asks the Worker of the speaker identification for the voice", async () => {
    const id = (await people.add("あおい"))!;
    await startRepeating("nui-1", id);
    const { readVoice: read } = speakerIdentificationReader(env.SPEAKER_IDENTIFICATION);
    expect(await say(speech(7), read)).toEqual({ transcript: "はい" });
    // Too short: as if it was not heard, so that the nui says the sentence again.
    expect(await say(new Uint8Array(100), read)).toEqual({ transcript: "" });
    expect(await voicesOf(id)).toEqual([7]);
    expect(await registrations.all()).toMatchObject([{ kept: 1, tooShort: 1 }]);
  });

  it("keeps nothing of a speech at another rate, or when the Worker fails", async () => {
    const id = (await people.add("あおい"))!;
    await startRepeating("nui-1", id);
    const read = vi.fn(async () => voice());
    expect(await say(speech(1), read, 24000)).toEqual({ transcript: "" });
    expect(read).not.toHaveBeenCalled();
    read.mockRejectedValue(new Error("the Worker is down"));
    expect(await say(speech(1), read)).toEqual({ transcript: "" });
    expect(await voicesOf(id)).toEqual([]);
    expect(await registrations.all()).toMatchObject([{ kept: 0, tooShort: 0 }]);
  });

  it("records what started the talk that begins the registration", async () => {
    await registrations.start("nui-1", (await people.add("あおい"))!);
    const c = context(async () => null);
    expect(await replyWithSentences(c, "はい", "turn-1", { heard: vi.fn() }, "wake_word")).toMatchObject({ speech: REPEAT_AFTER_ME });
    expect(c.deps.record).toHaveBeenCalledWith(expect.objectContaining({ turn: "turn-1", startedBy: "wake_word" }));
  });

  it("leaves the registration out when the database fails or it ended", async () => {
    const c = context(async () => null);
    const down = { ...c, env: { ...env, DB: { prepare: () => ({ bind: () => ({ first: async () => Promise.reject(new Error("D1 is down")) }) }) } } } as unknown as RouteContext;
    expect(await registersHere(down)).toBe(false);
    expect(await repeatsHere(down, [SENTENCES[0]], Date.now())).toBe(false);
    expect(await replyWithSentences(c, "はい", "turn-1", { heard: vi.fn() })).toBeNull();
  });
});

describe("Voices", () => {
  // A voice that points along the given numbers.
  const along = (...numbers: number[]) => {
    const v = new Float32Array(192);
    v.set(numbers);
    return v;
  };
  const register = async (name: string, ...voices: Float32Array[]) => {
    const id = (await people.add(name))!;
    await startRepeating("nui-1", id);
    for (const v of voices) await registrations.take("nui-1", Date.now(), v);
    return id;
  };

  it("compares a voice with the mean of each person's, however loud", async () => {
    const aoi = await register("あおい", along(1, 0), along(0, 5));
    const haru = await register("はる", along(0, 0, 1));
    const scores = (await Voices.all(env.DB)).compare(along(3, 3, 0));
    expect(scores.map((s) => s.personId)).toEqual([aoi, haru]);
    expect(scores[0].score).toBeCloseTo(1);
    expect(scores[1].score).toBeCloseTo(0);
    expect((await Voices.all(env.DB)).compare(along(0, 0, 2))[0]).toMatchObject({ personId: haru });
  });

  it("knows the owner only from a voice that is close, and closest to the owner's", async () => {
    const aoi = await register("あおい", along(1));
    const haru = await register("はる", along(0, 1));
    const isOwner = async (v: Float32Array) => {
      const voices = await Voices.all(env.DB);
      return voices.fromOwner(voices.compare(v));
    };
    expect(await isOwner(along(1))).toBe(false);
    expect(await people.setOwner(aoi)).toBe(true);
    expect(await isOwner(along(1))).toBe(true);
    expect(await isOwner(along(OWNER_SCORE + 0.01, 0, Math.sqrt(1 - (OWNER_SCORE + 0.01) ** 2)))).toBe(true);
    expect(await isOwner(along(OWNER_SCORE - 0.01, 0, Math.sqrt(1 - (OWNER_SCORE - 0.01) ** 2)))).toBe(false);
    // Like the owner, but more like someone else.
    expect(await isOwner(along(0.6, 0.8))).toBe(false);

    // One owner at a time.
    await people.setOwner(haru);
    expect((await people.all()).map((p) => p.owner)).toEqual([0, 1]);
    expect(await isOwner(along(1))).toBe(false);
    expect(await people.setOwner(-1)).toBe(false);
    await people.setOwner(null);
    expect((await people.all()).map((p) => p.owner)).toEqual([0, 0]);
  });

  it("has none without a registered voice", async () => {
    await people.add("あおい");
    expect((await Voices.all(env.DB)).none).toBe(true);
  });
});

describe("the page that registers voices", () => {
  const get = (path = "") => handle(new Request(BASE + path), env, deps);
  const post = (path: string, body: unknown, headers: Record<string, string> = { "x-nui-dashboard": "speaker-identification" }) =>
    handle(
      new Request(`${BASE}/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
      env,
      deps,
    );
  const shown = async () => (await (await get("/people")).json()) as { people: Person[]; registrations: Registration[] };

  it("serves the page behind Access", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("登録をはじめる");
    const closed = { ...env, REQUIRE_ACCESS: "true" };
    for (const path of ["", "/people", "/nuis", "/talks"]) expect((await handle(new Request(BASE + path), closed, deps)).status).toBe(403);
  });

  it("registers a person, stops, adds more of the voice, and deletes", async () => {
    const res = await post("register", { nuiId: "nui-1", name: " あおい " });
    expect(res.status).toBe(200);
    const { personId } = (await res.json()) as { personId: number };
    expect(await shown()).toMatchObject({
      people: [{ id: personId, name: "あおい", voices: 0 }],
      registrations: [{ nuiId: "nui-1", personId, name: "あおい", kept: 0, needed: REGISTRATION_UTTERANCES, tooShort: 0, repeating: false }],
    });

    await registrations.startRepeating("nui-1");
    await registrations.take("nui-1", Date.now(), voice());
    expect((await post("stop", { nuiId: "nui-1" })).status).toBe(200);
    expect(await shown()).toMatchObject({ people: [{ voices: 1 }], registrations: [] });

    expect((await post("add-voices", { nuiId: "nui-2", personId })).status).toBe(200);
    expect(await shown()).toMatchObject({ people: [{ voices: 1 }], registrations: [{ nuiId: "nui-2", personId, kept: 0 }] });

    expect((await post("owner", { personId })).status).toBe(200);
    expect(await shown()).toMatchObject({ people: [{ owner: 1 }] });
    expect((await post("owner", { personId: null })).status).toBe(200);
    expect(await shown()).toMatchObject({ people: [{ owner: 0 }] });
    expect((await post("owner", { personId: personId + 1 })).status).toBe(404);

    expect((await post("delete", { personId })).status).toBe(200);
    expect(await shown()).toEqual({ people: [], registrations: [] });
    expect(await voicesOf(personId)).toEqual([]);
    expect((await post("delete", { personId })).status).toBe(404);
    expect((await post("add-voices", { nuiId: "nui-1", personId })).status).toBe(404);
  });

  it("does not register a name twice", async () => {
    await people.add("あおい");
    expect((await post("register", { nuiId: "nui-1", name: "あおい" })).status).toBe(409);
    expect((await shown()).registrations).toEqual([]);
  });

  it("refuses what is not from the page, and a bad name", async () => {
    for (const path of ["register", "add-voices", "stop", "owner", "delete"]) expect((await post(path, {}, {})).status).toBe(400);
    for (const name of ["", "  ", "あ".repeat(21)]) expect((await post("register", { nuiId: "", name })).status).toBe(400);
    expect((await shown()).people).toEqual([]);
  });

  it("shows the last talks that were compared, without the names", async () => {
    const store = dashboardStore(env);
    const event = { route: "GET /v1/live", deviceId: "nui-1", timings: {} };
    const voiceScores = [{ personId: 1, score: 0.6 }];
    await store.add({ ...event, at: 1, transcript: "こんにちは", voiceScores });
    await store.add({ ...event, at: 2, transcript: "うん", voiceScores: null });
    await store.add({ ...event, at: 3, transcript: "だれもいない" });
    const { talks } = (await (await get("/talks")).json()) as { talks: object[] };
    expect(talks.slice(0, 2)).toEqual([
      { id: expect.any(Number), at: 2, nuiId: "nui-1", transcript: "うん", scores: null, fromOwner: false },
      { id: expect.any(Number), at: 1, nuiId: "nui-1", transcript: "こんにちは", scores: voiceScores, fromOwner: false },
    ]);
  });

  it("lists the nuis that talked", async () => {
    expect(await (await get("/nuis")).json()).toEqual({ nuis: expect.any(Array) });
  });
});
