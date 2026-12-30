import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { Nui } from "../src/models/nui";
import { checkKana } from "../src/aquestalk/check";
import { SkillCodingJob } from "../src/models/skill-coding-job/job";
import { skillCodingJobNoticeText } from "../src/models/skill-coding-job/notices";
import type { SkillState } from "../src/models/skills/values";
import { storesOf } from "./tables";

const jobsOf = (now: () => number) => (nuiId: string) => new Nui(nuiId, storesOf({ now })).codingJobs;
import { type SkillCodingJobResult, STUCK_SKILL_CODING_JOB_MS } from "../src/models/skill-coding-job/values";

const JOB = "job-n";

async function addSkillCodingJob(state: string, id = JOB, nui = "nunui-1") {
  await env.DB.prepare(
    "INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at) VALUES (?, ?, 'create', ?, 'ひかる', '光る', 0)",
  )
    .bind(id, nui, state)
    .run();
}

const notices = () => env.DB.prepare("SELECT nui_id, skill_coding_job_id, sent_at FROM skill_coding_job_notices ORDER BY created_at").all();

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM skill_coding_jobs").run();
});

describe("the notice of a job", () => {
  it("is speech that the chip reads, for every end", () => {
    const saved: SkillCodingJobResult = { kind: "saved", skillId: 1, version: 1, state: "trial" };
    const ends: [SkillCodingJobResult, SkillState | null][] = [
      [saved, "trial"],
      [saved, "active"],
      [saved, "draft"],
      [saved, "stopped"],
      [saved, null],
      [{ kind: "needs_part", name: "音の大きさ", why: "手拍子" }, null],
      [{ kind: "name_taken" }, null],
      [{ kind: "limit", limit: "usd" }, null],
      [{ kind: "error", error: "x" }, null],
      [{ kind: "review", verdict: "reject", reasons: [] }, null],
      [{ kind: "no_verdict", why: "お手伝いできません" }, null],
    ];
    for (const [end, state] of ends) {
      const text = skillCodingJobNoticeText("みらくるらいと", end, state);
      expect(text, end.kind).toContain("みらくるらいと");
      expect(checkKana(text!), text!).toEqual([]);
    }
    expect(skillCodingJobNoticeText("ひかる", { kind: "submitted", summary: "", seconds: 1, source: "" })).toBeNull();
  });

  it("is kept once when the job ends, and not while it waits for the review", async () => {
    await addSkillCodingJob("running");
    await new SkillCodingJob(env.DB, JOB).submit({ kind: "submitted", summary: "光る", seconds: 3, source: "" });
    expect((await notices()).results).toEqual([]);
    await new SkillCodingJob(env.DB, JOB).end({ kind: "error", error: "x" }, 2);
    await new SkillCodingJob(env.DB, JOB).end({ kind: "error", error: "y" }, 3);
    expect((await notices()).results).toEqual([
      { nui_id: "nunui-1", skill_coding_job_id: JOB, sent_at: null },
    ]);
  });

  it("is not kept for a job that the owner stopped", async () => {
    await addSkillCodingJob("stopped");
    await new SkillCodingJob(env.DB, JOB).end({ kind: "limit", limit: "turns" }, 1);
    expect((await notices()).results).toEqual([]);
  });

  it("is read by the nui's replies until they told it", async () => {
    await addSkillCodingJob("running", "a");
    await addSkillCodingJob("running", "b", "nunui-2");
    await new SkillCodingJob(env.DB, "a").end({ kind: "needs_part", name: "x", why: "y" }, 1);
    await new SkillCodingJob(env.DB, "b").end({ kind: "needs_part", name: "x", why: "y" }, 2);
    const of = jobsOf(() => 100);
    const unread = await of("nunui-1").unreadNotices();
    expect(unread).toEqual([{ id: expect.any(String), text: skillCodingJobNoticeText("ひかる", { kind: "needs_part", name: "x", why: "y" }) }]);
    await of("nunui-1").markSent(unread.map((n) => n.id));
    expect(await of("nunui-1").unreadNotices()).toEqual([]);
    expect(await of("nunui-2").unreadNotices()).toHaveLength(1);
    await of("nunui-1").markSent([]);
  });

  it("is still to come while the nui's own job goes on, unless the job is stuck", async () => {
    let now = 0;
    const of = jobsOf(() => now);
    expect(await of("nunui-1").open()).toBeNull();
    await addSkillCodingJob("reviewing");
    expect(await of("nunui-1").open()).toEqual({ name: "ひかる", state: "reviewing", remakes: false, createdAt: 0 });
    expect(await of("nunui-2").open()).toBeNull();
    now = STUCK_SKILL_CODING_JOB_MS + 1;
    expect(await of("nunui-1").open()).toBeNull();
    now = 1;
    await new SkillCodingJob(env.DB, JOB).end({ kind: "error", error: "x" }, 1);
    expect(await of("nunui-1").open()).toBeNull();
  });

  it("tells a saved skill as it is when a reply reads the notice", async () => {
    await addSkillCodingJob("reviewing");
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("PRAGMA defer_foreign_keys = true"),
      env.DB.prepare("INSERT INTO skills (id, nui_id, name, summary, state, active_version, created_at, updated_at) VALUES (900, 'nunui-1', 'ひかる', '光る', 'trial', 1, ?, ?)").bind(now, now),
      env.DB.prepare("INSERT INTO skill_versions (skill_id, number, summary, source, seconds, created_at) VALUES (900, 1, '光る', 'a = 1', 1, ?)").bind(now),
      env.DB.prepare(
        `UPDATE skill_coding_jobs SET state = 'done', skill_id = 900, ended_at = 1,
           result = '{"kind":"saved","skillId":900,"version":1,"state":"trial"}' WHERE id = ?`,
      ).bind(JOB),
    ]);
    await env.DB.prepare("INSERT INTO skill_coding_job_notices (id, nui_id, skill_coding_job_id, created_at) VALUES ('n1', 'nunui-1', ?, 1)").bind(JOB).run();
    const of = jobsOf(Date.now);
    expect(await of("nunui-1").unreadNotices()).toEqual([{ id: "n1", text: "ひかるの/わざが/できたよ。" }]);
    // The owner made it a draft after the job saved it.
    await env.DB.prepare("UPDATE skills SET state = 'draft' WHERE id = 900").run();
    expect((await of("nunui-1").unreadNotices())[0].text).toBe("ひかるの/わざが/できたよ。もちぬしさんが/いいよって/いったら/つかえるよ。");
    // And let the draft be used.
    await env.DB.prepare("UPDATE skills SET state = 'active' WHERE id = 900").run();
    expect((await of("nunui-1").unreadNotices())[0].text).toBe("ひかるの/わざが/できたよ。");
    await env.DB.prepare("DELETE FROM skills WHERE id = 900").run();
  });
});
