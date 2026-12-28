import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { CONFIRM_MS, confirmCode, SIGNAL_MS, STUCK_CODING_JOB_MS, skillNameOf, storedCodingJobs } from "../src/coding/proposals";
import { checkSyntax } from "../src/llm/syntax";
import "./tables";

const PROPOSED_SKILL = { name: "ひかる", summary: "3回赤く光る", request: "3回赤く光ってから、おわったよと言う" };

// The store with a clock that the test moves.
function codingJobs() {
  const clock = { now: 1_000_000 };
  return { clock, store: storedCodingJobs(env.DB, () => clock.now) };
}

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM coding_jobs"), env.DB.prepare("DELETE FROM skill_proposals")]);
});

describe("the name of a skill to make", () => {
  it("is hiragana, from katakana too", () => {
    expect(skillNameOf(" ミラクルライト ")).toBe("みらくるらいと");
    expect(skillNameOf("ぽんぽんうらない")).toBe("ぽんぽんうらない");
  });

  it("refuses kanji, spaces, symbols and long names", () => {
    for (const name of ["光る", "ひか る", 'ひかる"', "ひかる#", "", "あいうえおかきくけこさしす"]) expect(skillNameOf(name)).toBeNull();
  });
});

describe("the code that asks", () => {
  it("compiles", async () => {
    expect(await checkSyntax(confirmCode("ひかる", "0b9f6a52-8a1e-4b7f-9d2c-3e4f5a6b7c8d"))).toEqual({ ok: true });
  });
});

describe("proposals and jobs", () => {
  it("starts a job after the answer, once", async () => {
    const { clock, store } = codingJobs();
    const proposed = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    clock.now += 30_000;
    expect(await store.confirm("nunui-1")).toBe("ひかる");
    clock.now += 5_000;
    const started = await store.start("nunui-1", proposed.id);
    expect(started).toMatchObject({ started: true, name: "ひかる" });
    const job = await env.DB.prepare("SELECT * FROM coding_jobs").first();
    expect(job).toMatchObject({ nui_id: "nunui-1", proposal_id: proposed.id, kind: "create", state: "queued", name: "ひかる", request: PROPOSED_SKILL.request });
    // The same signal again does not start a second job.
    await env.DB.prepare("UPDATE coding_jobs SET state = 'done'").run();
    expect(await store.start("nunui-1", proposed.id)).toEqual({ started: false, why: "unconfirmed" });
  });

  it("refuses a proposal that was not confirmed", async () => {
    const { store } = codingJobs();
    const proposed = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    expect(await store.start("nunui-1", proposed.id)).toEqual({ started: false, why: "unconfirmed" });
    expect(await store.start("nunui-1", "not-an-id")).toEqual({ started: false, why: "unconfirmed" });
  });

  it("confirms only a recent proposal of the same nui", async () => {
    const { clock, store } = codingJobs();
    await store.propose("nunui-1", PROPOSED_SKILL);
    expect(await store.confirm("nunui-2")).toBeNull();
    expect(await store.confirm(null)).toBeNull();
    clock.now += CONFIRM_MS + 1;
    expect(await store.confirm("nunui-1")).toBeNull();
  });

  it("refuses a signal from another nui, or too late", async () => {
    const { clock, store } = codingJobs();
    const proposed = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    await store.confirm("nunui-1");
    expect(await store.start("nunui-2", proposed.id)).toEqual({ started: false, why: "unconfirmed" });
    clock.now += SIGNAL_MS + 1;
    expect(await store.start("nunui-1", proposed.id)).toEqual({ started: false, why: "unconfirmed" });
  });

  it("confirms only the newest proposal, once", async () => {
    const { clock, store } = codingJobs();
    await store.propose("nunui-1", PROPOSED_SKILL);
    clock.now += 1000;
    await store.propose("nunui-1", { ...PROPOSED_SKILL, name: "うたう" });
    expect(await store.confirm("nunui-1")).toBe("うたう");
    // The reply of the newer one stopped the code that asked about the older.
    expect(await store.confirm("nunui-1")).toBeNull();
  });

  it("has one job at a time on a nui", async () => {
    const { store } = codingJobs();
    const first = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in first)) throw new Error("busy");
    await store.confirm("nunui-1");
    const second = await store.propose("nunui-1", { ...PROPOSED_SKILL, name: "うたう" });
    if (!("id" in second)) throw new Error("busy");
    await store.confirm("nunui-1");
    expect(await store.start("nunui-1", first.id)).toMatchObject({ started: true });
    expect(await store.start("nunui-1", second.id)).toEqual({ started: false, why: "busy" });
    expect(await store.propose("nunui-1", PROPOSED_SKILL)).toEqual({ busy: true });
    // Other nuis are not held up.
    expect(await store.propose("nunui-2", PROPOSED_SKILL)).toHaveProperty("id");
  });

  it("takes a job that is not over after an hour as stuck", async () => {
    const { clock, store } = codingJobs();
    const first = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in first)) throw new Error("busy");
    await store.confirm("nunui-1");
    await store.start("nunui-1", first.id);
    clock.now += STUCK_CODING_JOB_MS + 1;
    expect(await store.propose("nunui-1", PROPOSED_SKILL)).toHaveProperty("id");
  });

  it("keeps a nui without a certificate under the empty id", async () => {
    const { store } = codingJobs();
    await store.propose(null, PROPOSED_SKILL);
    expect(await env.DB.prepare("SELECT nui_id FROM skill_proposals").first()).toEqual({ nui_id: "" });
    expect(await store.confirm(null)).toBe("ひかる");
  });
});
