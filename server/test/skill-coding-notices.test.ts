import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { checkKana } from "../src/aquestalk/check";
import { endSkillCodingJob, type SkillCodingJobResult } from "../src/skills/coding/job";
import { skillCodingJobNoticeText } from "../src/skills/coding/notices";
import { storedSkillProposals } from "../src/skills/proposals";
import "./tables";

const JOB = "job-n";

async function addSkillCodingJob(state: string, id = JOB, nui = "nunui-1") {
  await env.DB.prepare(
    "INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at) VALUES (?, ?, 'create', ?, 'ひかる', '光る', 0)",
  )
    .bind(id, nui, state)
    .run();
}

const notices = () => env.DB.prepare("SELECT nui_id, skill_coding_job_id, text, delivered_at FROM skill_coding_job_notices ORDER BY created_at").all();

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM skill_coding_jobs").run();
});

describe("the notice of a job", () => {
  it("is speech that the chip reads, for every end", () => {
    const ends: SkillCodingJobResult[] = [
      { kind: "saved", skillId: 1, version: 1, state: "trial" },
      { kind: "saved", skillId: 1, version: 1, state: "draft" },
      { kind: "needs_part", name: "音の大きさ", why: "手拍子" },
      { kind: "limit", limit: "usd" },
      { kind: "error", error: "x" },
      { kind: "review", verdict: "reject", reasons: [] },
    ];
    for (const end of ends) {
      const text = skillCodingJobNoticeText("みらくるらいと", end);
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
      { nui_id: "nunui-1", skill_coding_job_id: JOB, text: skillCodingJobNoticeText("ひかる", { kind: "error", error: "x" }), delivered_at: null },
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
    const skillProposals = storedSkillProposals(env.DB, () => 100);
    const unread = await skillProposals.unread("nunui-1");
    expect(unread).toEqual([{ id: expect.any(String), text: skillCodingJobNoticeText("ひかる", { kind: "needs_part", name: "x", why: "y" }) }]);
    await skillProposals.delivered(unread.map((n) => n.id));
    expect(await skillProposals.unread("nunui-1")).toEqual([]);
    expect(await skillProposals.unread("nunui-2")).toHaveLength(1);
    await skillProposals.delivered([]);
  });
});
