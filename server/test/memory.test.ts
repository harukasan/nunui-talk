import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NuiEvent } from "../src/models/conversation/event";
import { DashboardStore } from "../src/models/conversation/store";
import { deleteEpisodes, writeEpisodes } from "../src/models/memory/episodes";
import { People } from "../src/models/speaker-identification/people";
import { OWNER_SCORE } from "../src/models/speaker-identification/voices";
import "./tables";

const MINUTE = 60_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const event = (transcript: string, more: Partial<NuiEvent> = {}): NuiEvent => ({
  at: 1000,
  route: "GET /v1/live",
  deviceId: "nui-1",
  transcript,
  timings: {},
  ...more,
});

type Episode = { id: string; nui_id: string | null; started_at: number };
const episodes = async () => (await env.DB.prepare("SELECT * FROM episodes ORDER BY started_at, rowid").all<Episode>()).results;

// The episodes as lines, in the order of what was said and run.
async function remembered(): Promise<string[][]> {
  const { results } = await env.DB.prepare(
    `SELECT episode_id, seq, speaker || ': ' || text AS line FROM utterances
     UNION ALL SELECT episode_id, seq, 'program: ' || COALESCE(code, skill_name || ' ' || COALESCE(skill_version, '?')) FROM programs
     ORDER BY seq`,
  ).all<{ episode_id: string; line: string }>();
  return (await episodes()).map(({ id }) => results.filter((row) => row.episode_id === id).map((row) => row.line));
}

// Each test has a store of its own, and the same D1.
let store: DurableObjectStub<DashboardStore>;
let stores = 0;
beforeEach(async () => {
  store = env.DASHBOARD.getByName(`memory-${++stores}`);
  await env.DB.prepare("DELETE FROM episodes").run();
});

const alarmAt = () => runInDurableObject(store, (_, state) => state.storage.getAlarm());

// Runs the alarm until it waits for a later time or nothing is left. It may also
// run on its own, and is not set while it runs.
async function rememberAll(): Promise<void> {
  const left = () =>
    runInDurableObject(store, (_, state) =>
      state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE remembered = 0").one().n);
  do await runDurableObjectAlarm(store);
  while ((await left()) > 0 && ((await alarmAt()) ?? 0) <= Date.now());
}

// Makes the store as a version before the long-term memory left it.
const before = (events: NuiEvent[]) =>
  runInDurableObject(store, (_, state) => {
    state.storage.sql.exec("DROP TABLE events");
    state.storage.sql.exec("CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL)");
    for (const e of events) state.storage.sql.exec("INSERT INTO events (event) VALUES (?)", JSON.stringify(e));
    new DashboardStore(state, env);
  });

const history = async () => (await store.history(null, 100, null, null)).reverse();

describe("the long-term memory", () => {
  it("gets who said what, and what the nui ran", async () => {
    await store.add(event("じゃんけんしよう", { turn: "t1", speech: "いいよ。", code: "x = listen\n" }));
    await store.add(event("", { route: "code say", said: ["じゃんけん", "ぽん"], at: 2000 }));
    await store.add(event("ぐー", { route: "GET /v1/hear", choices: ["ぐー"], choice: "ぐー", at: 3000 }));
    await store.add(event("ひかって", { speech: "ひかるね。", skill: "ひかる", skillVersion: 2, code: "Light.on\n", at: 4000 }));
    await rememberAll();
    expect(await episodes()).toEqual([{ id: expect.stringMatching(UUID), nui_id: "nui-1", started_at: 1000 }]);
    expect(await remembered()).toEqual([
      [
        "person: じゃんけんしよう",
        "nui: いいよ。",
        "program: x = listen\n",
        "nui: じゃんけん\nぽん",
        "person: ぐー",
        "person: ひかって",
        "nui: ひかるね。",
        // The store of the skills has the code of the version.
        "program: ひかる 2",
      ],
    ]);
    const { results } = await env.DB.prepare("SELECT at FROM utterances ORDER BY seq").all<{ at: number }>();
    expect(results.map(({ at }) => at)).toEqual([1000, 1000, 2000, 3000, 4000, 4000]);
  });

  it("gets how the person felt with what was said, and loses it with the episode", async () => {
    const feelingsReading = { version: 2, feeling: { うれしい: 0.612, ふつう: 0.388 }, mood: { ごきげん: 0.7 }, brightness: 3.8, energy: null };
    await writeEpisodes(env.DB, [
      {
        id: "felt",
        events: [
          event("やったあ", { speech: "よかったね", feeling: "うれしい", mood: "ごきげん", feelingsReading }),
          event("つかれた", { feeling: "つかれた", mood: "しんぱい" }),
          event("きこえる？"),
          event("あ".repeat(400_000), { feeling: "ふつう", mood: "のんびり" }),
        ],
      },
    ]);
    const felt = () => env.DB.prepare("SELECT * FROM utterance_feelings ORDER BY seq").all().then(({ results }) => results);
    const row = (seq: number, feeling: string, mood: string) =>
      ({ episode_id: "felt", seq, feeling, mood, brightness: null, energy: null, version: 1, probabilities: null });
    expect(await felt()).toEqual([
      {
        ...row(1, "うれしい", "ごきげん"),
        brightness: 3.8,
        version: 2,
        probabilities: JSON.stringify({ feeling: feelingsReading.feeling, mood: feelingsReading.mood }),
      },
      row(3, "つかれた", "しんぱい"),
      // Its utterance goes on in the next row.
      row(5, "ふつう", "のんびり"),
    ]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM utterances").first("n")).toBe(6);
    await deleteEpisodes(env.DB);
    expect(await felt()).toEqual([]);
  });

  it("gets who said it, when the voice was known, and forgets that with the person", async () => {
    const people = new People(env.DB);
    await env.DB.prepare("DELETE FROM speaker_identification_people").run();
    const [aoi, haru, gone] = [(await people.add("あおい"))!, (await people.add("はる"))!, (await people.add("いない"))!];
    const score = (personId: number, score: number) => ({ personId, score });
    await store.add(event("あおいだよ", { speech: "うん。", voiceScores: [score(aoi, OWNER_SCORE), score(haru, 0.1)] }));
    await store.add(event("だれでしょう", { voiceScores: [score(haru, OWNER_SCORE - 0.01), score(aoi, 0.2)] }));
    // Known only together with the wake word.
    await store.add(event("うん", { voiceScores: [score(haru, 0.36), score(aoi, 0.2)], fromOwner: true }));
    await store.add(event("みじかい", { voiceScores: null }));
    await store.add(event("とうろくなし"));
    // Deleted before the episode is over.
    await store.add(event("もういない", { voiceScores: [score(gone, 0.9)] }));
    await store.add(event("あ".repeat(400_000), { voiceScores: [score(haru, 0.9)] }));
    await people.delete(gone);
    await rememberAll();
    const said = async () =>
      (await env.DB.prepare("SELECT substr(text, 1, 6) AS text, person_id FROM utterances ORDER BY seq").all<{ text: string; person_id: number | null }>())
        .results.map(({ text, person_id }) => [text, person_id]);
    const others = [["みじかい", null], ["とうろくなし", null], ["もういない", null]];
    const long = "あ".repeat(6);
    expect(await said()).toEqual([["あおいだよ", aoi], ["うん。", null], ["だれでしょう", null], ["うん", haru], ...others, [long, haru], [long, haru]]);
    expect(await people.delete(haru)).toBe(true);
    expect(await said()).toEqual([["あおいだよ", aoi], ["うん。", null], ["だれでしょう", null], ["うん", null], ...others, [long, null], [long, null]]);
  });

  it("does not get how a reply came about", async () => {
    await store.add(event("しりとりしよう", { turn: "t1", speech: "いいよ。", code: "bad\n" }));
    await store.add(event("しりとりしよう", { route: "POST /v1/fix", error: "NoMethodError", speech: "いいよ。", code: "good\n" }));
    await store.add(event("りすのつぎ", { route: "POST /v1/ask", speech: "すいか" }));
    await store.add(event("りす", { route: "GET /v1/hear" }));
    // What the listen heard comes again with think.
    await store.add(event("りす", { handedBack: true, speech: "すいか。" }));
    await store.add(event("", { route: "stopped", turn: "t1" }));
    await store.add(event("", { speech: "きこえなかったよ。" }));
    await rememberAll();
    expect(await remembered()).toEqual([
      ["person: しりとりしよう", "nui: いいよ。", "program: good\n", "person: りす", "nui: すいか。"],
    ]);
  });

  it("gets what a tap cut off, also before it ran", async () => {
    await store.add(event("おどって", { turn: "t1", speech: "いいよ。", code: "dance\n" }));
    await store.add(event("", { route: "stopped", turn: "t1" }));
    await store.add(event("うたって", { turn: "t2", skill: "うた", skillVersion: 1, code: "sing\n" }));
    await rememberAll();
    await store.add(event("", { route: "stopped", turn: "t2", at: 1000 + 60 * MINUTE }));
    await rememberAll();
    expect(await remembered()).toEqual([
      ["person: おどって", "nui: いいよ。", "program: dance\n", "person: うたって", "program: うた 1"],
    ]);
  });

  it("keeps a code that ran for long before it failed", async () => {
    await store.add(event("1じかんはかって", { code: "long\n" }));
    await store.add(event("1じかんはかって", { route: "POST /v1/fix", error: "Timeout", code: "fixed\n", at: 1000 + 16 * MINUTE }));
    await rememberAll();
    expect(await remembered()).toEqual([["person: 1じかんはかって", "program: long\n"], ["program: fixed\n"]]);
  });

  it("does not get the skills that started and the coding jobs", async () => {
    await store.add(event("ひかって", { speech: "うん。" }));
    await store.add(event("", { route: "skill coding job", skill: "ひかる", skillCodingJobId: "job" }));
    await store.add(event("", { route: "skill started", skill: "ひかる", skillCodeId: "0123456789abcdef" }));
    await store.add(event("", { route: "skill ended", skill: "ひかる", skillCodeId: "0123456789abcdef", skillResult: "done", skillMs: 1000 }));
    await rememberAll();
    expect(await remembered()).toEqual([["person: ひかって", "nui: うん。"]]);
  });

  it("makes no episode of only a tap", async () => {
    await store.add(event("", { speech: "きこえなかったよ。" }));
    await rememberAll();
    expect(await episodes()).toEqual([]);
    expect(await alarmAt()).toBeNull();
  });

  it("gets an episode once it is quiet, each nui on its own", async () => {
    const now = Date.now();
    await store.add(event("むかし", { at: now - 60 * MINUTE }));
    await store.add(event("もうひとつのぬい", { at: now - 20 * MINUTE, deviceId: null }));
    await store.add(event("さっき", { at: now - 10 * MINUTE }));
    await store.add(event("いま", { at: now - 5 * MINUTE }));
    expect(await alarmAt()).toBeGreaterThan(now + 14 * MINUTE);
    await rememberAll();
    expect(await remembered()).toEqual([["person: むかし"], ["person: もうひとつのぬい"]]);
    expect((await episodes()).map((e) => e.nui_id)).toEqual(["nui-1", null]);
    // It will have been quiet for long enough.
    expect(await alarmAt()).toBe(now + 10 * MINUTE);
  });

  it("cuts an episode that is never quiet before a talk", async () => {
    const now = Date.now();
    for (let i = 0; i < 41; i++) {
      await store.add(event(`はなし${i}`, { at: now + i }));
      await store.add(event(`こたえ${i}`, { at: now + i, route: "GET /v1/hear" }));
    }
    await rememberAll();
    const [first, ...others] = await remembered();
    expect(others).toEqual([]);
    expect([first.length, first.at(-1)]).toEqual([80, "person: こたえ39"]);
  });

  it("waits for a reply that is going on, and gets what was said to one that failed", async () => {
    await store.add(event("まえ"));
    // Quiet for long enough by now, but not until the talk that is going on.
    await store.add(event("すこしまえ", { at: Date.now() - 16 * MINUTE }));
    await store.add(event("かぞえて", { turn: "t1", stage: "heard", at: Date.now() - 4 * MINUTE }));
    await rememberAll();
    expect(await remembered()).toEqual([["person: まえ"]]);
    expect(await alarmAt()).toBeGreaterThan(Date.now());
    await store.add(event("かぞえて", { turn: "t1", stage: "speech", speech: "いち。", at: Date.now() - 15 * MINUTE }));
    await runDurableObjectAlarm(store);
    expect(await remembered()).toEqual([["person: まえ"], ["person: すこしまえ", "person: かぞえて", "nui: いち。"]]);
  });

  it("gets the events kept before it, without their stages", async () => {
    await before([
      event("かぞえて", { turn: "t1", stage: "heard" }),
      event("かぞえて", { turn: "t1", stage: "speech", speech: "いち。" }),
      event("かぞえて", { turn: "t1", speech: "いち。", code: "puts(1)" }),
      event("", { turn: "t1", route: "stopped" }),
      event("おどって", { turn: "t2", stage: "heard" }),
    ]);
    expect((await history()).map((e) => [e.turn, e.route, e.stage])).toEqual([
      ["t1", "GET /v1/live", undefined],
      ["t1", "stopped", undefined],
      ["t2", "GET /v1/live", "heard"],
    ]);
    await store.add(event("いま"));
    await rememberAll();
    expect(await remembered()).toEqual([
      ["person: かぞえて", "nui: いち。", "program: puts(1)", "person: おどって", "person: いま"],
    ]);
  });

  it("gets many events over several rounds", async () => {
    // Three episodes an hour of seven talks, which the rounds do not end with.
    const old = Array.from({ length: 1099 }, (_, i) => event(`むかし${i}`, { at: Math.floor(i / 7) * 20 * MINUTE }));
    await before(old);
    await store.add(event("いま", { at: Date.now() }));
    await rememberAll();
    const all = await remembered();
    expect(all.map((lines) => lines.length)).toEqual(Array(157).fill(7));
    expect(all.flat()).toEqual(old.map((e) => `person: ${e.transcript}`));
  });

  it("gets events that are too long for D1, and the ones after them", async () => {
    // More than the 2,000,000 bytes of a row of D1, where the store takes 8MB: in
    // characters of 4 bytes, and in ones that get longer as JSON.
    const long = "x" + "🐶".repeat(510_000);
    const code = "\n".repeat(1_020_000);
    await before([event("まえ"), event(long), event("おどって", { code }), event("あと", { speech: "うん。" })]);
    await store.add(event("いま"));
    await rememberAll();
    const { results: said } = await env.DB.prepare(
      "SELECT text FROM utterances JOIN episodes ON id = episode_id ORDER BY episodes.rowid, seq",
    ).all<{ text: string }>();
    const texts = said.map(({ text }) => text);
    expect([texts[0], ...texts.slice(-4)]).toEqual(["まえ", "おどって", "あと", "うん。", "いま"]);
    const pieces = texts.slice(1, -4);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("") === long).toBe(true);
    expect(pieces.every((piece) => piece.isWellFormed())).toBe(true);
    const { results: ran } = await env.DB.prepare("SELECT code FROM programs ORDER BY seq").all<{ code: string }>();
    expect(ran.map((row) => row.code).join("") === code).toBe(true);
    // The D1 of the tests takes longer ones too.
    const sizes = [...pieces, ...ran.map((row) => row.code)].map((text) => new TextEncoder().encode(JSON.stringify(text)).length);
    expect(Math.max(...sizes)).toBeLessThan(1_900_000);
    expect(await alarmAt()).toBeNull();
  });

  it("gets many long events in one episode", async () => {
    await before(Array.from({ length: 4 }, (_, i) => event("あ".repeat(300_000), { at: i })));
    await store.add(event("いま"));
    await rememberAll();
    expect((await remembered()).flat()).toHaveLength(5);
  });

  it("keeps the events that D1 did not take, and writes them later", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await env.DB.exec("ALTER TABLE episodes RENAME TO away");
    await store.add(event("むかし"));
    await runDurableObjectAlarm(store);
    expect(await alarmAt()).toBeGreaterThan(Date.now() + MINUTE);
    // Older than the newest 20000, and not in D1.
    await runInDurableObject(store, (_, state) => state.storage.sql.exec("UPDATE sqlite_sequence SET seq = 30000 WHERE name = 'events'"));
    await store.add(event("いま"));
    expect((await history()).map((e) => e.transcript)).toEqual(["むかし", "いま"]);

    await env.DB.exec("ALTER TABLE away RENAME TO episodes");
    await rememberAll();
    // The first was cut before the other came.
    expect(await remembered()).toEqual([["person: むかし"], ["person: いま"]]);
    await store.add(event("つぎ"));
    expect((await history()).map((e) => e.transcript)).toEqual(["いま", "つぎ"]);
  });

  it("gets the same episode when it is written again", async () => {
    await store.add(event("おなじ", { speech: "うん。", code: "puts(1)" }));
    await rememberAll();
    const first = [await episodes(), await remembered()];
    // As if the store had failed right after D1 took it.
    await runInDurableObject(store, (_, state) => state.storage.sql.exec("UPDATE events SET remembered = 0"));
    await store.add(event("つぎ"));
    await rememberAll();
    expect([(await episodes()).slice(0, 1), (await remembered()).slice(0, 1)]).toEqual(first);
    expect(await episodes()).toHaveLength(2);
  });

  it("is deleted with the records, also when it is being written", async () => {
    await store.add(event("けす", { code: "puts(1)" }));
    await rememberAll();
    await store.add(event("これもけす"));
    await Promise.all([runDurableObjectAlarm(store), store.deleteAll()]);
    for (const table of ["episodes", "utterances", "programs"]) {
      expect((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results).toEqual([]);
    }
    await store.add(event("のこす"));
    await rememberAll();
    expect(await remembered()).toEqual([["person: のこす"]]);
  });

  it("keeps the records when D1 cannot delete its own", async () => {
    await store.add(event("のこる"));
    await rememberAll();
    await env.DB.exec("ALTER TABLE episodes RENAME TO away");
    const failed = await runInDurableObject(store, (instance) => instance.deleteAll().then(() => false, () => true));
    await env.DB.exec("ALTER TABLE away RENAME TO episodes");
    expect(failed).toBe(true);
    expect((await history()).map((e) => e.transcript)).toEqual(["のこる"]);
  });
});
