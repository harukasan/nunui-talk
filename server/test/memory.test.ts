import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NuiEvent } from "../src/dashboard/event";
import type { DashboardStore } from "../src/dashboard/store";
import "./memory-tables";

type Row = { id: number; nui_id: string | null; at: number; route: string; conversation_id: string; exchange_id: string | null; stage: string | null; event: string };

const event = (transcript: string, more: Partial<NuiEvent> = {}): NuiEvent => ({
  at: 1000,
  route: "GET /v1/live",
  deviceId: "nui-1",
  transcript,
  timings: {},
  ...more,
});

const rows = async () => (await env.MEMORY.prepare("SELECT * FROM events ORDER BY id").all<Row>()).results;
const transcripts = async () => (await rows()).map((row) => (JSON.parse(row.event) as NuiEvent).transcript);

// Each test has a store of its own, and the same D1.
let store: DurableObjectStub<DashboardStore>;
let stores = 0;
beforeEach(async () => {
  store = env.DASHBOARD.getByName(`memory-${++stores}`);
  await env.MEMORY.prepare("DELETE FROM events").run();
});

// Runs the alarm until every event of the store is copied.
async function copyAll(): Promise<void> {
  const left = () =>
    runInDurableObject(store, (_, state) => {
      const copied = "SELECT COALESCE(MAX(value), 0) FROM settings WHERE key = 'copied'";
      return state.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM events WHERE id > (${copied})`).one().n;
    });
  while ((await left()) > 0) await runDurableObjectAlarm(store);
}

// Puts events in the store as a version before the long-term memory did.
const keep = (count: number, transcript: (i: number) => string, firstId = 1) =>
  runInDurableObject(store, (_, state) => {
    for (let i = 0; i < count; i++) {
      state.storage.sql.exec("INSERT INTO events (id, event) VALUES (?, ?)", firstId + i, JSON.stringify(event(transcript(i))));
    }
  });

describe("the long-term memory", () => {
  it("gets every event, with the code", async () => {
    await store.add(event("かぞえて", { turn: "t1", speech: "いち。", code: 'say("いち")\n' }));
    await store.add(event("だれ", { at: 2000, route: "POST /v1/ask", deviceId: null }));
    await copyAll();
    const all = await rows();
    expect(all).toEqual([
      expect.objectContaining({ nui_id: "nui-1", at: 1000, route: "GET /v1/live", exchange_id: "t1", stage: null }),
      expect.objectContaining({ nui_id: null, at: 2000, route: "POST /v1/ask", exchange_id: null, stage: null }),
    ]);
    // What has a column is not in the JSON again.
    expect(JSON.parse(all[0].event)).toEqual({ transcript: "かぞえて", speech: "いち。", code: 'say("いち")\n', timings: {} });
  });

  it("keeps an exchange once, here and in D1", async () => {
    await store.add(event("かぞえて", { turn: "t1", stage: "heard" }));
    // Copied while the LLM still writes.
    await copyAll();
    expect((await rows()).map((row) => row.stage)).toEqual(["heard"]);
    await store.add(event("かぞえて", { turn: "t1", stage: "speech", speech: "いち。" }));
    await store.add(event("かぞえて", { turn: "t1", speech: "いち。" }));
    // A stage that comes late, and a tap in the exchange.
    await store.add(event("かぞえて", { turn: "t1", stage: "speech", speech: "いち。" }));
    await store.add(event("", { turn: "t1", route: "stopped" }));
    // One that failed on the way.
    await store.add(event("おどって", { turn: "t2", stage: "heard" }));
    await copyAll();
    const kept = [
      ["GET /v1/live", "t1", null],
      ["stopped", "t1", null],
      ["GET /v1/live", "t2", "heard"],
    ];
    expect((await rows()).map((row) => [row.route, row.exchange_id, row.stage])).toEqual(kept);
    expect((await store.history(null, 10, null, null)).reverse().map((e) => [e.route, e.turn, e.stage ?? null])).toEqual(kept);
  });

  it("gets the stages kept before it only once", async () => {
    await runInDurableObject(store, (_, state) => {
      for (const more of [{ stage: "heard" }, { stage: "speech", speech: "いち。" }, { speech: "いち。", code: "puts(1)" }]) {
        state.storage.sql.exec("INSERT INTO events (event) VALUES (?)", JSON.stringify({ ...event("かぞえて", { turn: "t1" }), ...more }));
      }
    });
    await store.add(event("いま"));
    await copyAll();
    expect((await rows()).map((row) => [row.id, row.stage])).toEqual([
      [3, null],
      [4, null],
    ]);
  });

  it("tells the conversations apart by a pause, for each nui", async () => {
    const minute = 60_000;
    await store.add(event("じゃんけんしよう", { at: 0, turn: "t1" }));
    await store.add(event("ぐー", { at: 9 * minute, route: "GET /v1/hear" }));
    await store.add(event("こんにちは", { at: 10 * minute, deviceId: "nui-2" }));
    // Goes on from the events of an earlier copy.
    await copyAll();
    await store.add(event("もういっかい", { at: 18 * minute, turn: "t2" }));
    await store.add(event("おはよう", { at: 29 * minute, turn: "t3" }));
    await copyAll();
    const ids = (await rows()).map((row) => row.conversation_id);
    expect(ids.map((id) => ids.indexOf(id))).toEqual([0, 0, 2, 0, 4]);
  });

  it("gets the version of a skill in place of its code", async () => {
    await store.add(event("ひかって", { speech: "ひかるね。", skill: "ひかる", skillVersion: 2, code: "Light.on\n" }));
    await copyAll();
    expect(JSON.parse((await rows())[0].event)).toEqual({
      transcript: "ひかって",
      speech: "ひかるね。",
      skill: "ひかる",
      skillVersion: 2,
      timings: {},
    });
  });

  it("gets the events kept before it, over several alarms", async () => {
    await keep(1100, (i) => `むかし${i}`);
    await store.add(event("いま"));
    await copyAll();
    const all = await transcripts();
    expect(all).toHaveLength(1101);
    expect([all[0], all[1099], all[1100]]).toEqual(["むかし0", "むかし1099", "いま"]);
  });

  it("splits long events, so that they fit in one value of D1", async () => {
    await keep(4, () => "あ".repeat(300_000));
    await store.add(event("いま"));
    await copyAll();
    expect(await transcripts()).toHaveLength(5);
  });

  it("moves the events copied under a nui's former id", async () => {
    await store.add(event("まえ", { deviceId: "fingerprint" }));
    await copyAll();
    await store.add(event("あと", { formerDeviceId: "fingerprint" }));
    await copyAll();
    expect((await rows()).map((row) => row.nui_id)).toEqual(["nui-1", "nui-1"]);
  });

  it("keeps the events that D1 did not take, and copies them later", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await env.MEMORY.exec("ALTER TABLE events RENAME TO away");
    // Older than the newest 20000, which would be deleted once copied.
    await keep(1, () => "むかし");
    await keep(1, () => "さいきん", 30_000);
    await store.add(event("いま"));
    await runDurableObjectAlarm(store);
    expect(await runInDurableObject(store, (_, state) => state.storage.getAlarm())).toBeGreaterThan(Date.now() + 60_000);
    expect((await store.history(null, 10, null, null)).map((e) => e.transcript)).toEqual(["いま", "さいきん", "むかし"]);

    await env.MEMORY.exec("ALTER TABLE away RENAME TO events");
    await runDurableObjectAlarm(store);
    expect(await transcripts()).toEqual(["むかし", "さいきん", "いま"]);
    await store.add(event("つぎ"));
    expect((await store.history(null, 10, null, null)).map((e) => e.transcript)).toEqual(["つぎ", "いま", "さいきん"]);
    await copyAll();
    expect(await transcripts()).toEqual(["むかし", "さいきん", "いま", "つぎ"]);
  });

  it("is deleted with the records, also when a copy is under way", async () => {
    await store.add(event("けす"));
    await copyAll();
    await store.add(event("これもけす"));
    await Promise.all([runDurableObjectAlarm(store), store.deleteAll()]);
    expect(await rows()).toEqual([]);
    await store.add(event("のこす"));
    await copyAll();
    expect(await transcripts()).toEqual(["のこす"]);
  });

  it("keeps the records when D1 cannot delete its own", async () => {
    await store.add(event("のこる"));
    await copyAll();
    await env.MEMORY.exec("ALTER TABLE events RENAME TO away");
    const failed = await runInDurableObject(store, (instance) => instance.deleteAll().then(() => false, () => true));
    await env.MEMORY.exec("ALTER TABLE away RENAME TO events");
    expect(failed).toBe(true);
    expect((await store.history(null, 10, null, null)).map((e) => e.transcript)).toEqual(["のこる"]);
  });
});
