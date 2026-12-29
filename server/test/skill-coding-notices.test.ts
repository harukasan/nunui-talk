import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { checkKana } from "../src/aquestalk/check";
import { endSkillCodingJob, type SkillCodingJobResult } from "../src/skills/coding/job";
import { skillCodingJobNoticeText, storedSkillCodingJobNotices } from "../src/skills/coding/notices";
import { STUCK_SKILL_CODING_JOB_MS } from "../src/skills/coding/states";
import type { SkillState } from "../src/skills/store";
import "./tables";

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
    await endSkillCodingJob(env.DB, JOB, { kind: "submitted", summary: "光る", seconds: 3, source: "" }, 1);
    expect((await notices()).results).toEqual([]);
    await endSkillCodingJob(env.DB, JOB, { kind: "error", error: "x" }, 2);
    await endSkillCodingJob(env.DB, JOB, { kind: "error", error: "y" }, 3);
    expect((await notices()).results).toEqual([
      { nui_id: "nunui-1", skill_coding_job_id: JOB, sent_at: null },
    ]);
  });

  it("is not kept for a job that the owner stopped", async () => {
    await addSkillCodingJob("stopped");
    await endSkillCodingJob(env.DB, JOB, { kind: "limit", limit: "turns" }, 1);
    expect((await notices()).results).toEqual([]);
  });

  it("is read by the nui's replies until they told it", async () => {
    await addSkillCodingJob("running", "a");
    await addSkillCodingJob("running", "b", "nunui-2");
    await endSkillCodingJob(env.DB, "a", { kind: "needs_part", name: "x", why: "y" }, 1);
    await endSkillCodingJob(env.DB, "b", { kind: "needs_part", name: "x", why: "y" }, 2);
    const store = storedSkillCodingJobNotices(env.DB, () => 100);
    const unread = await store.unread("nunui-1");
    expect(unread).toEqual([{ id: expect.any(String), text: skillCodingJobNoticeText("ひかる", { kind: "needs_part", name: "x", why: "y" }) }]);
    await store.sent(unread.map((n) => n.id));
    expect(await store.unread("nunui-1")).toEqual([]);
    expect(await store.unread("nunui-2")).toHaveLength(1);
    await store.sent([]);
  });

  it("is still to come while the nui's own job goes on, unless the job is stuck", async () => {
    let now = 0;
    const store = storedSkillCodingJobNotices(env.DB, () => now);
    expect(await store.working("nunui-1")).toBe(false);
    await addSkillCodingJob("reviewing");
    expect(await store.working("nunui-1")).toBe(true);
    expect(await store.working("nunui-2")).toBe(false);
    now = STUCK_SKILL_CODING_JOB_MS + 1;
    expect(await store.working("nunui-1")).toBe(false);
    now = 1;
    await endSkillCodingJob(env.DB, JOB, { kind: "error", error: "x" }, 1);
    expect(await store.working("nunui-1")).toBe(false);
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
    const store = storedSkillCodingJobNotices(env.DB);
    expect(await store.unread("nunui-1")).toEqual([{ id: "n1", text: expect.stringContaining("ひかるしてって") }]);
    // The owner stopped it after the job saved it.
    await env.DB.prepare("UPDATE skills SET state = 'stopped' WHERE id = 900").run();
    expect(await store.unread("nunui-1")).toEqual([{ id: "n1", text: skillCodingJobNoticeText("ひかる", { kind: "saved", skillId: 900, version: 1, state: "trial" }, "stopped") }]);
    expect((await store.unread("nunui-1"))[0].text).not.toContain("いってみてね");
    // Or let a draft be used.
    await env.DB.prepare("UPDATE skills SET state = 'active' WHERE id = 900").run();
    expect((await store.unread("nunui-1"))[0].text).toContain("ひかるしてって");
    await env.DB.prepare("DELETE FROM skills WHERE id = 900").run();
  });
});
