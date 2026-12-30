import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { speakerIdentificationReader } from "../src/clients/speaker-identification";
import type { RouteContext } from "../src/controllers/context";
import { registerVoice } from "../src/controllers/talk";
import type { Deps } from "../src/deps";
import { handle } from "../src/index";
import { People, type Person } from "../src/models/speaker-identification/people";
import { type Registration, REGISTRATION_MS, REGISTRATION_UTTERANCES, Registrations } from "../src/models/speaker-identification/registrations";
import "./tables";

const BASE = "http://nui.test/dashboard/speaker-identification";
const deps = {} as Deps;
const people = new People(env.DB);
const registrations = new Registrations(env.DB);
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
    for (let i = 1; i < REGISTRATION_UTTERANCES; i++) expect(await registrations.take("nui-1", Date.now(), voice(i))).toBe(true);
    expect(await registrations.all()).toEqual([
      { nuiId: "nui-1", personId: id, name: "あおい", kept: REGISTRATION_UTTERANCES - 1, needed: REGISTRATION_UTTERANCES, tooShort: 0 },
    ]);
    // Two at the same time do not make one too many.
    const last = await Promise.all([8, 9].map((v) => registrations.take("nui-1", Date.now(), voice(v))));
    expect(last.filter((kept) => kept)).toHaveLength(1);
    expect(await registrations.all()).toEqual([]);
    expect(await registrations.takes("nui-1", Date.now())).toBe(false);
    expect((await voicesOf(id)).length).toBe(REGISTRATION_UTTERANCES);
    expect((await voicesOf(id)).slice(0, 4)).toEqual([1, 2, 3, 4]);
    expect(await people.all()).toMatchObject([{ id, name: "あおい", voices: REGISTRATION_UTTERANCES }]);
  });

  it("counts the utterances that were too short", async () => {
    const id = (await people.add("あおい"))!;
    await registrations.start("nui-1", id);
    expect(await registrations.take("nui-1", Date.now(), null)).toBe(true);
    expect(await registrations.all()).toMatchObject([{ kept: 0, tooShort: 1 }]);
    expect(await voicesOf(id)).toEqual([]);
  });

  it("takes only what is said to its nui, after it started and before it is forgotten", async () => {
    const id = (await people.add("あおい"))!;
    await registrations.start("", id);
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
  });

  it("registers one person at a time at a nui", async () => {
    const [first, second] = [(await people.add("あおい"))!, (await people.add("ひなた"))!];
    await registrations.start("nui-1", first);
    await registrations.take("nui-1", Date.now(), voice(1));
    await registrations.start("nui-1", second);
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

describe("registerVoice", () => {
  // 0.5 s of PCM whose first sample is `value`.
  const speech = (value: number) => {
    const pcm = new Uint8Array(16000);
    pcm[0] = value;
    return pcm;
  };

  // Registers a speech, and waits for what goes on after the reply.
  async function say(pcm: Uint8Array, readVoice: Deps["readVoice"], rate = 16000) {
    const after: Promise<unknown>[] = [];
    const c = { env, deps: { readVoice }, ctx: { waitUntil: (p: Promise<unknown>) => after.push(p) }, deviceId: "nui-1", route: "test" };
    registerVoice(c as unknown as RouteContext, pcm, rate, Date.now());
    await Promise.all(after);
  }

  it("asks the Worker of the speaker identification for the voice", async () => {
    const id = (await people.add("あおい"))!;
    await registrations.start("nui-1", id);
    const read = speakerIdentificationReader(env.SPEAKER_IDENTIFICATION);
    await say(speech(7), read);
    await say(new Uint8Array(100), read);
    expect(await voicesOf(id)).toEqual([7]);
    expect(await registrations.all()).toMatchObject([{ kept: 1, tooShort: 1 }]);
  });

  it("does not compute the voice when nobody is registered", async () => {
    const read = vi.fn(async () => voice());
    await say(speech(1), read);
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps nothing of a speech at another rate, or when the Worker fails", async () => {
    const id = (await people.add("あおい"))!;
    await registrations.start("nui-1", id);
    const read = vi.fn(async () => voice());
    await say(speech(1), read, 24000);
    expect(read).not.toHaveBeenCalled();
    read.mockRejectedValue(new Error("the Worker is down"));
    await say(speech(1), read);
    expect(await voicesOf(id)).toEqual([]);
    expect(await registrations.all()).toMatchObject([{ kept: 0, tooShort: 0 }]);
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
    for (const path of ["", "/people", "/nuis"]) expect((await handle(new Request(BASE + path), closed, deps)).status).toBe(403);
  });

  it("registers a person, stops, adds more of the voice, and deletes", async () => {
    const res = await post("register", { nuiId: "nui-1", name: " あおい " });
    expect(res.status).toBe(200);
    const { personId } = (await res.json()) as { personId: number };
    expect(await shown()).toMatchObject({
      people: [{ id: personId, name: "あおい", voices: 0 }],
      registrations: [{ nuiId: "nui-1", personId, name: "あおい", kept: 0, needed: REGISTRATION_UTTERANCES, tooShort: 0 }],
    });

    await registrations.take("nui-1", Date.now(), voice());
    expect((await post("stop", { nuiId: "nui-1" })).status).toBe(200);
    expect(await shown()).toMatchObject({ people: [{ voices: 1 }], registrations: [] });

    expect((await post("add-voices", { nuiId: "nui-2", personId })).status).toBe(200);
    expect(await shown()).toMatchObject({ people: [{ voices: 1 }], registrations: [{ nuiId: "nui-2", personId, kept: 0 }] });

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
    for (const path of ["register", "add-voices", "stop", "delete"]) expect((await post(path, {}, {})).status).toBe(400);
    for (const name of ["", "  ", "あ".repeat(21)]) expect((await post("register", { nuiId: "", name })).status).toBe(400);
    expect((await shown()).people).toEqual([]);
  });

  it("lists the nuis that talked", async () => {
    expect(await (await get("/nuis")).json()).toEqual({ nuis: expect.any(Array) });
  });
});
