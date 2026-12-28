import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_MS, confirmCode, STUCK_CODING_JOB_MS, skillNameOf, storedSkillProposals } from "../src/skills/proposals";
import { checkSyntax } from "../src/llm/syntax";
import "./tables";

const PROPOSED_SKILL = { name: "ひかる", summary: "3回赤く光る", request: "3回赤く光ってから、おわったよと言う" };

// The store with a clock that the test moves.
function skillProposals() {
  const clock = { now: 1_000_000 };
  return { clock, store: storedSkillProposals(env.DB, () => clock.now) };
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

describe("proposals and coding jobs", () => {
  it("starts a coding job when the nui accepts, once", async () => {
    const { clock, store } = skillProposals();
    const proposed = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    clock.now += 30_000;
    const accepted = await store.accept("nunui-1", proposed.id);
    expect(accepted).toMatchObject({ accepted: true, name: "ひかる" });
    const job = await env.DB.prepare("SELECT * FROM coding_jobs").first();
    expect(job).toMatchObject({ nui_id: "nunui-1", proposal_id: proposed.id, kind: "create", state: "queued", name: "ひかる", request: PROPOSED_SKILL.request });
    expect(await env.DB.prepare("SELECT accepted_at FROM skill_proposals").first()).toEqual({ accepted_at: clock.now });
    // Accepting it again does not start a second coding job.
    await env.DB.prepare("UPDATE coding_jobs SET state = 'done'").run();
    clock.now += 1;
    expect(await store.accept("nunui-1", proposed.id)).toEqual({ accepted: false, why: "not_found" });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM coding_jobs").first()).toEqual({ n: 1 });
  });

  it("refuses an unknown proposal, one of another nui, and one too old", async () => {
    const { clock, store } = skillProposals();
    const proposed = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    expect(await store.accept("nunui-1", "not-an-id")).toEqual({ accepted: false, why: "not_found" });
    expect(await store.accept("nunui-2", proposed.id)).toEqual({ accepted: false, why: "not_found" });
    expect(await store.accept(null, proposed.id)).toEqual({ accepted: false, why: "not_found" });
    clock.now += ACCEPT_MS + 1;
    expect(await store.accept("nunui-1", proposed.id)).toEqual({ accepted: false, why: "not_found" });
    expect(await env.DB.prepare("SELECT accepted_at FROM skill_proposals").first()).toEqual({ accepted_at: null });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM coding_jobs").first()).toEqual({ n: 0 });
  });

  it("has one coding job at a time on a nui", async () => {
    const { store } = skillProposals();
    const first = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in first)) throw new Error("busy");
    const second = await store.propose("nunui-1", { ...PROPOSED_SKILL, name: "うたう" });
    if (!("id" in second)) throw new Error("busy");
    expect(await store.accept("nunui-1", first.id)).toMatchObject({ accepted: true });
    expect(await store.accept("nunui-1", second.id)).toEqual({ accepted: false, why: "busy" });
    // The proposal that was refused stays as it was.
    expect(await env.DB.prepare("SELECT accepted_at FROM skill_proposals WHERE id = ?").bind(second.id).first()).toEqual({
      accepted_at: null,
    });
    expect(await store.propose("nunui-1", PROPOSED_SKILL)).toEqual({ busy: true });
    // Other nuis are not held up.
    expect(await store.propose("nunui-2", PROPOSED_SKILL)).toHaveProperty("id");
  });

  it("takes a coding job that is not over after an hour as stuck", async () => {
    const { clock, store } = skillProposals();
    const first = await store.propose("nunui-1", PROPOSED_SKILL);
    if (!("id" in first)) throw new Error("busy");
    await store.accept("nunui-1", first.id);
    clock.now += STUCK_CODING_JOB_MS + 1;
    expect(await store.propose("nunui-1", PROPOSED_SKILL)).toHaveProperty("id");
  });

  it("keeps a nui without a certificate under the empty id", async () => {
    const { store } = skillProposals();
    const proposed = await store.propose(null, PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    expect(await env.DB.prepare("SELECT nui_id FROM skill_proposals").first()).toEqual({ nui_id: "" });
    expect(await store.accept(null, proposed.id)).toMatchObject({ accepted: true });
  });
});
