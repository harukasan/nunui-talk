import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Nui } from "../src/models/nui";
import { SkillCodingJob } from "../src/models/skill-coding-job/job";
import { confirmCode, confirmDeleteCode, SKILL_CODING_JOB_NOT_STARTED, SKILL_NOT_DELETED } from "../src/views/confirm";
import { SkillProposal, type SkillProposalInput } from "../src/models/skills/proposal";
import { ACCEPT_MS } from "../src/models/skills/nui-proposals";
import { checkSyntax } from "../src/picoruby/syntax";
import { simulate } from "../src/clients/simulator/simulate";
import { Workspace } from "../src/models/skill-coding-job/files";
import { NuiSkills } from "../src/models/skills/nui-skills";
import { Skill } from "../src/models/skills/skill";
import { storesOf } from "./tables";
import { STUCK_SKILL_CODING_JOB_MS } from "../src/models/skill-coding-job/values";

const INPUT: SkillProposalInput = { name: "ひかる", summary: "3回赤く光る", request: "3回赤く光ってから、おわったよと言う" };

// A proposal that SkillProposal.create took.
function checked(input: SkillProposalInput): SkillProposal {
  const proposal = SkillProposal.create(input);
  if ("problems" in proposal) throw new Error(proposal.problems.join(" "));
  return proposal;
}

const PROPOSED_SKILL = checked(INPUT);

// The proposals of the nuis with a clock that the test moves.
function skillProposals(run = vi.fn(async (_skillCodingJobId: string) => {}), db: D1Database = env.DB) {
  const clock = { now: 1_000_000 };
  const stores = storesOf({ db, now: () => clock.now, runner: { start: run, answered: async () => {} } });
  return { clock, run, proposalsOf: (nuiId: string | null) => new Nui(nuiId, stores).proposals };
}

// The database, whose first batches fail: "before" they are written, or with
// the answer lost "after" they were.
function failingBatches(...failures: ("before" | "after")[]): D1Database {
  return new Proxy(env.DB, {
    get(db, name) {
      if (name !== "batch") {
        const value = Reflect.get(db, name, db);
        return typeof value === "function" ? value.bind(db) : value;
      }
      return async (statements: D1PreparedStatement[]) => {
        const failure = failures.shift();
        if (failure === "before") throw new Error("not written");
        const results = await db.batch(statements);
        if (failure === "after") throw new Error("lost answer");
        return results;
      };
    },
  });
}

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM skill_coding_jobs"), env.DB.prepare("DELETE FROM skill_proposals"), env.DB.prepare("DELETE FROM skills")]);
});

const skillOf = async (id: number) => (await Skill.find(env.DB, id))!;

describe("a proposal that the LLM offered", () => {
  it("has its name in hiragana, from katakana too", () => {
    expect(SkillProposal.create({ ...INPUT, name: " ミラクルライト " })).toEqual({ ...INPUT, name: "みらくるらいと" });
    expect(SkillProposal.create({ ...INPUT, name: "ぽんぽんうらない" })).toEqual({ ...INPUT, name: "ぽんぽんうらない" });
  });

  it("refuses kanji, spaces, symbols, and names shorter than 2 or longer than 12", () => {
    for (const name of ["光る", "ひか る", 'ひかる"', "ひかる#", "", "ひ", "あいうえおかきくけこさしす"]) {
      expect(SkillProposal.create({ ...INPUT, name })).toEqual({ problems: [expect.stringContaining("name")] });
    }
  });

  it("refuses a summary that is not one line of 200 characters at most", () => {
    for (const summary of ["", "ひかる\nおと", "一行目\r二行目", "あ".repeat(201)]) {
      expect(SkillProposal.create({ ...INPUT, summary })).toEqual({ problems: [expect.stringContaining("summary")] });
    }
    expect(SkillProposal.create({ ...INPUT, summary: "あ".repeat(200) })).not.toHaveProperty("problems");
  });

  it("refuses a request longer than 4000 characters, rather than cut its end", () => {
    expect(SkillProposal.create({ ...INPUT, request: "あ".repeat(4001) })).toEqual({ problems: [expect.stringContaining("request")] });
    expect(SkillProposal.create({ ...INPUT, request: "あ".repeat(4000) })).not.toHaveProperty("problems");
    expect(SkillProposal.create({ ...INPUT, request: " " })).toEqual({ problems: [expect.stringContaining("request")] });
  });
});

describe("the code that asks", () => {
  it("compiles", async () => {
    expect(await checkSyntax(confirmCode("ひかる", "0b9f6a52-8a1e-4b7f-9d2c-3e4f5a6b7c8d"))).toEqual({ ok: true });
  });

  // What the code does after it asked, for one answer of listen.
  const after = async (answer: string | null) => {
    const { ok, events } = await simulate(confirmCode("さんすうくいず", "p-1"), { listen: [answer] });
    expect(ok).toBe(true);
    const listened = events.findIndex((e) => e.call === "listen");
    return events.slice(listened + 1).map((e) => [e.call, ...(e.args ?? [])]);
  };

  it("accepts the proposal only on yes", async () => {
    // The simulator accepts none, so the code says that it could not start.
    expect(await after("いいよ")).toEqual([
      ["Skill.accept_proposal", "p-1"],
      ["say", SKILL_CODING_JOB_NOT_STARTED],
    ]);
  });

  it("ends on no, and when nobody answered", async () => {
    for (const answer of ["やめる", null]) expect(await after(answer)).toEqual([["say", "わかった、やめて/おくね。"]]);
  });

  it("gives any other answer to the LLM, with the name and without the id", async () => {
    expect(await after("算数じゃなくて、三択。")).toEqual([
      ["think", "わざ「さんすうくいず」をつくっていいかきいたら、「算数じゃなくて、三択。」とこたえた"],
    ]);
  });
});

describe("the code that asks to delete a skill", () => {
  const after = async (answer: string | null) => {
    const { ok, events } = await simulate(confirmDeleteCode("ひかる"), { listen: [answer] });
    expect(ok).toBe(true);
    const listened = events.findIndex((e) => e.call === "listen");
    return events.slice(listened + 1).map((e) => [e.call, ...(e.args ?? [])]);
  };

  it("deletes only on yes", async () => {
    // The simulator deletes none, so the code says that it could not.
    expect(await after("いいよ")).toEqual([
      ["Skill.delete", "ひかる"],
      ["say", SKILL_NOT_DELETED],
    ]);
    for (const answer of ["やめる", null]) expect(await after(answer)).toEqual([["say", "わかった、けさないで/おくね。"]]);
    expect(await after("うたうほう")).toEqual([["think", "わざ「ひかる」を消していいかきいたら、「うたうほう」とこたえた"]]);
  });
});

describe("proposals and coding jobs", () => {
  it("starts a coding job when the nui accepts, once", async () => {
    const { clock, run, proposalsOf } = skillProposals();
    const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    clock.now += 30_000;
    const accepted = await proposalsOf("nunui-1").accept(proposed.id);
    expect(accepted).toMatchObject({ accepted: true, name: "ひかる" });
    if (!accepted.accepted) throw new Error("not accepted");
    expect(run).toHaveBeenCalledExactlyOnceWith(accepted.skillCodingJobId);
    const job = await env.DB.prepare("SELECT * FROM skill_coding_jobs").first();
    expect(job).toMatchObject({ nui_id: "nunui-1", skill_proposal_id: proposed.id, kind: "create", state: "queued", name: "ひかる", request: PROPOSED_SKILL.request });
    expect(await env.DB.prepare("SELECT accepted_at FROM skill_proposals").first()).toEqual({ accepted_at: clock.now });
    // Accepting it again does not start a second coding job: a nui that lost
    // the answer hears that the first one goes on, and another nui does not.
    clock.now += 1;
    expect(await proposalsOf("nunui-1").accept(proposed.id)).toEqual({ ...accepted, again: true });
    expect(await proposalsOf("nunui-2").accept(proposed.id)).toEqual({ accepted: false, why: "not_found" });
    expect(run).toHaveBeenCalledOnce();
    await env.DB.prepare("UPDATE skill_coding_jobs SET state = 'done'").run();
    clock.now += 1;
    expect(await proposalsOf("nunui-1").accept(proposed.id)).toEqual({ accepted: false, why: "not_found" });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM skill_coding_jobs").first()).toEqual({ n: 1 });
  });

  it("starts a job that makes again a skill that the nui has, from its active version", async () => {
    const skills = new NuiSkills(env.DB, "nunui-1");
    const { id } = await skills.save({ name: "ひかる", summary: "光る", source: "a = 1\n", seconds: 1, note: "メモ" });
    await skills.save({ name: "ひかる", summary: "光る", source: "a = 2\n", seconds: 1 });
    await (await skillOf(id)).rollback(1);
    // One that its owner stopped can be made again too.
    await (await skillOf(id)).setState("stopped");
    // The batch runs twice, and puts the files there once.
    const { proposalsOf } = skillProposals(undefined, failingBatches("after"));
    const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    expect(proposed).toEqual({ id: expect.any(String), name: "ひかる", remakes: true });
    const accepted = await proposalsOf("nunui-1").accept((proposed as { id: string }).id);
    if (!accepted.accepted) throw new Error("not accepted");
    const job = new SkillCodingJob(env.DB, accepted.skillCodingJobId);
    expect(await job.record()).toMatchObject({ kind: "repair", skillId: id, name: "ひかる", state: "queued" });
    const files = new Workspace(env.DB, job.id);
    expect(await files.read("skill.rb")).toBe("a = 1\n");
    expect(await files.read("notes.md")).toBe("メモ");
    await job.begin();
    expect(await job.running()).toMatchObject({ remakes: true });
    expect(await new Nui("nunui-1", storesOf({ now: () => 0 })).codingJobs.open()).toMatchObject({ name: "ひかる", remakes: true });
  });

  it("does not accept a proposal when the skill of its name is another than the nui asked about", async () => {
    const skills = new NuiSkills(env.DB, "nunui-1");
    const { proposalsOf } = skillProposals();
    const propose = async () => {
      const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
      if (!("id" in proposed)) throw new Error("busy");
      return proposed;
    };
    const refused = { accepted: false, why: "not_found" };
    // Saved after the nui asked about a new skill.
    const made = await propose();
    expect(made.remakes).toBe(false);
    const { id } = await skills.save({ name: "ひかる", summary: "手で", source: "a = 1\n", seconds: 1 });
    expect(await proposalsOf("nunui-1").accept(made.id)).toEqual(refused);
    // Deleted after the nui asked about making it again.
    const again = await propose();
    expect(again.remakes).toBe(true);
    await (await skillOf(id)).delete();
    expect(await proposalsOf("nunui-1").accept(again.id)).toEqual(refused);
    // Restored after the nui asked about a new skill.
    const fresh = await propose();
    expect(fresh.remakes).toBe(false);
    await (await skillOf(id)).restore();
    expect(await proposalsOf("nunui-1").accept(fresh.id)).toEqual(refused);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM skill_coding_jobs").first()).toEqual({ n: 0 });
    expect(await proposalsOf("nunui-1").accept(again.id)).toMatchObject({ accepted: true });
  });

  it("finds a skill saved with a katakana name, and not one of another nui", async () => {
    const skills = new NuiSkills(env.DB, "nunui-1");
    await skills.save({ name: "ヒカル", summary: "光る", source: "a = 1\n", seconds: 1 });
    const { proposalsOf } = skillProposals();
    expect(await proposalsOf("nunui-1").propose(PROPOSED_SKILL)).toMatchObject({ name: "ヒカル", remakes: true });
    const other = await proposalsOf("nunui-2").propose(PROPOSED_SKILL);
    expect(other).toMatchObject({ name: "ひかる", remakes: false });
    const accepted = await proposalsOf("nunui-2").accept((other as { id: string }).id);
    if (!accepted.accepted) throw new Error("not accepted");
    expect(await new SkillCodingJob(env.DB, accepted.skillCodingJobId).record()).toMatchObject({ kind: "create", skillId: null });
    expect(await new Workspace(env.DB, accepted.skillCodingJobId).list()).toEqual([]);
  });

  it("fails the job when the runner does not take it", async () => {
    const { proposalsOf } = skillProposals(vi.fn(async () => Promise.reject(new Error("workflow down"))));
    const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    await expect(proposalsOf("nunui-1").accept(proposed.id)).rejects.toThrow("workflow down");
    expect(await env.DB.prepare("SELECT state, result, ended_at FROM skill_coding_jobs").first()).toEqual({
      state: "failed",
      result: JSON.stringify({ kind: "error", error: "workflow down" }),
      ended_at: 1_000_000,
    });
    // The nui may offer again.
    expect(await proposalsOf("nunui-1").propose(PROPOSED_SKILL)).toHaveProperty("id");
  });

  it("accepts when the runner began the job though its answer was lost", async () => {
    const { proposalsOf } = skillProposals(
      vi.fn(async (skillCodingJobId: string) => {
        await new SkillCodingJob(env.DB, skillCodingJobId).begin();
        throw new Error("lost answer");
      }),
    );
    const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    const accepted = await proposalsOf("nunui-1").accept(proposed.id);
    const job = await env.DB.prepare("SELECT id, state, result FROM skill_coding_jobs").first();
    expect(accepted).toEqual({ accepted: true, skillCodingJobId: job?.id, name: "ひかる" });
    expect(job).toMatchObject({ state: "running", result: null });
  });

  it.each([
    { name: "was written though its answer was lost", failures: ["after"] },
    { name: "was not written", failures: ["before"] },
    { name: "failed twice", failures: ["after", "before"] },
  ] as { name: string; failures: ("before" | "after")[] }[])("starts one coding job when the acceptance $name", async ({ failures }) => {
    const { clock, run, proposalsOf } = skillProposals(undefined, failingBatches(...failures));
    // A stuck job, which the acceptance ends and tells of once.
    await env.DB.prepare(
      `INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at)
       VALUES ('stuck', 'nunui-1', 'create', 'running', 'うたう', '', ?)`,
    )
      .bind(clock.now)
      .run();
    clock.now += STUCK_SKILL_CODING_JOB_MS + 1;
    const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    const accepted = await proposalsOf("nunui-1").accept(proposed.id);
    if (!accepted.accepted) throw new Error("not accepted");
    expect(accepted.name).toBe("ひかる");
    expect(run).toHaveBeenCalledExactlyOnceWith(accepted.skillCodingJobId);
    const { results } = await env.DB.prepare("SELECT id, state FROM skill_coding_jobs ORDER BY created_at").all();
    expect(results).toEqual([
      { id: "stuck", state: "failed" },
      { id: accepted.skillCodingJobId, state: "queued" },
    ]);
    expect(await new Nui("nunui-1", storesOf()).codingJobs.unreadNotices()).toHaveLength(1);
  });

  it("throws when the acceptance keeps failing, and the nui may accept the proposal later", async () => {
    const { run, proposalsOf } = skillProposals(undefined, failingBatches("before", "before", "before"));
    const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    await expect(proposalsOf("nunui-1").accept(proposed.id)).rejects.toThrow("not written");
    expect(run).not.toHaveBeenCalled();
    expect(await proposalsOf("nunui-1").accept(proposed.id)).toMatchObject({ accepted: true });
    expect(run).toHaveBeenCalledOnce();
  });

  it("accepts a proposal when the nui checks it, and tells later that its job is over", async () => {
    const { run, clock, proposalsOf } = skillProposals();
    const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    expect(await proposalsOf("nunui-2").check(proposed.id)).toEqual({ accepted: false, why: "not_found", name: null, over: false });
    expect(await proposalsOf("nunui-1").check("not-an-id")).toEqual({ accepted: false, why: "not_found", name: null, over: false });
    const accepted = await proposalsOf("nunui-1").check(proposed.id);
    if (!accepted.accepted) throw new Error("not accepted");
    expect(accepted).toEqual({ accepted: true, skillCodingJobId: expect.any(String), name: "ひかる" });
    expect(await proposalsOf("nunui-1").check(proposed.id)).toEqual({ ...accepted, again: true });
    await new SkillCodingJob(env.DB, accepted.skillCodingJobId).stop();
    expect(await proposalsOf("nunui-1").check(proposed.id)).toEqual({ accepted: false, why: "not_found", name: "ひかる", over: true });
    expect(run).toHaveBeenCalledOnce();
    // One that came too late was never accepted.
    const late = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in late)) throw new Error("busy");
    clock.now += ACCEPT_MS + 1;
    expect(await proposalsOf("nunui-1").check(late.id)).toEqual({ accepted: false, why: "not_found", name: "ひかる", over: false });
  });

  it("refuses an unknown proposal, one of another nui, and one too old", async () => {
    const { clock, proposalsOf } = skillProposals();
    const proposed = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    expect(await proposalsOf("nunui-1").accept("not-an-id")).toEqual({ accepted: false, why: "not_found" });
    expect(await proposalsOf("nunui-2").accept(proposed.id)).toEqual({ accepted: false, why: "not_found" });
    expect(await proposalsOf(null).accept(proposed.id)).toEqual({ accepted: false, why: "not_found" });
    clock.now += ACCEPT_MS + 1;
    expect(await proposalsOf("nunui-1").accept(proposed.id)).toEqual({ accepted: false, why: "not_found" });
    expect(await env.DB.prepare("SELECT accepted_at FROM skill_proposals").first()).toEqual({ accepted_at: null });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM skill_coding_jobs").first()).toEqual({ n: 0 });
  });

  it("has one coding job at a time on a nui", async () => {
    const { proposalsOf } = skillProposals();
    const first = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in first)) throw new Error("busy");
    const second = await proposalsOf("nunui-1").propose(checked({ ...INPUT, name: "うたう" }));
    if (!("id" in second)) throw new Error("busy");
    expect(await proposalsOf("nunui-1").accept(first.id)).toMatchObject({ accepted: true });
    expect(await proposalsOf("nunui-1").accept(second.id)).toEqual({ accepted: false, why: "busy" });
    // The proposal that was refused stays as it was.
    expect(await env.DB.prepare("SELECT accepted_at FROM skill_proposals WHERE id = ?").bind(second.id).first()).toEqual({
      accepted_at: null,
    });
    expect(await proposalsOf("nunui-1").propose(PROPOSED_SKILL)).toEqual({ busy: true });
    // Other nuis are not held up.
    expect(await proposalsOf("nunui-2").propose(PROPOSED_SKILL)).toHaveProperty("id");
  });

  it("takes a coding job that is not over after an hour as stuck, and ends it when the nui accepts another proposal", async () => {
    const { clock, proposalsOf } = skillProposals();
    const first = await proposalsOf("nunui-1").propose(PROPOSED_SKILL);
    if (!("id" in first)) throw new Error("busy");
    const started = await proposalsOf("nunui-1").accept(first.id);
    if (!started.accepted) throw new Error("not accepted");
    clock.now += STUCK_SKILL_CODING_JOB_MS + 1;
    const second = await proposalsOf("nunui-1").propose(checked({ ...INPUT, name: "うたう" }));
    if (!("id" in second)) throw new Error("busy");
    // A proposal that is not accepted leaves the stuck job as it is.
    expect(await proposalsOf("nunui-1").accept("no-such-proposal")).toEqual({ accepted: false, why: "not_found" });
    expect(await env.DB.prepare("SELECT state, ended_at FROM skill_coding_jobs WHERE id = ?").bind(started.skillCodingJobId).first()).toEqual({
      state: "queued",
      ended_at: null,
    });
    expect(await proposalsOf("nunui-1").accept(second.id)).toMatchObject({ accepted: true, name: "うたう" });
    const { results } = await env.DB.prepare("SELECT name, state, ended_at, result FROM skill_coding_jobs ORDER BY created_at").all();
    expect(results).toEqual([
      { name: "ひかる", state: "failed", ended_at: clock.now, result: JSON.stringify({ kind: "stuck" }) },
      { name: "うたう", state: "queued", ended_at: null, result: null },
    ]);
    // The nui tells of the stuck job, as of a failed one, once.
    expect((await new Nui("nunui-1", storesOf()).codingJobs.unreadNotices()).map((n) => n.text)).toEqual([
      "ごめんね、ひかるの/わざわ/つくれ/なかったよ。",
    ]);
    expect(await env.DB.prepare("SELECT skill_coding_job_id FROM skill_coding_job_notices").all()).toMatchObject({
      results: [{ skill_coding_job_id: started.skillCodingJobId }],
    });
  });

  it("keeps only a proposal that SkillProposal.create made", () => {
    // @ts-expect-error: an object of the same fields is not a checked proposal.
    const unchecked: SkillProposal = { name: "ひ", summary: "", request: "" };
    expect(unchecked).not.toBeInstanceOf(SkillProposal);
    expect(PROPOSED_SKILL).toBeInstanceOf(SkillProposal);
  });

  it("keeps a nui without a certificate under the empty id", async () => {
    const { proposalsOf } = skillProposals();
    const proposed = await proposalsOf(null).propose(PROPOSED_SKILL);
    if (!("id" in proposed)) throw new Error("busy");
    expect(await env.DB.prepare("SELECT nui_id FROM skill_proposals").first()).toEqual({ nui_id: "" });
    expect(await proposalsOf(null).accept(proposed.id)).toMatchObject({ accepted: true });
  });
});
