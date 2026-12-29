import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Deps } from "../src/deps";
import { handle } from "../src/index";
import type { SkillCodingJobProgress } from "../src/models/skill-coding-job/progress";
import { NuiSkills } from "../src/models/skills/nui-skills";
import { keepTrace, type Trace } from "../src/models/skill-coding-job/traces";
import "./tables";

const progress = (id: string) => handle(new Request(`http://nui.test/dashboard/skills/coding-jobs/progress?id=${id}`), env, {} as Deps);
const read = async (id: string) => (await (await progress(id)).json()) as SkillCodingJobProgress;

const job = (state: string, result: object | null = null) =>
  env.DB.prepare(
    `INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at, result)
     VALUES ('p1', 'nunui-p', 'create', ?, 'ひかる', '**赤**く光る', 10, ?)`,
  )
    .bind(state, result && JSON.stringify(result))
    .run();

const turn = (n: number, at: number, calls: [name: string, args: object, output: string][], outcome = "continue", searches = 0) =>
  env.DB.prepare(
    `INSERT INTO skill_coding_job_turns (skill_coding_job_id, n, response_id, calls, outputs, usd, outcome, simulations, fetches, at, searches)
     VALUES ('p1', ?, 'r', ?, ?, 0, ?, 0, 0, ?, ?)`,
  )
    .bind(
      n,
      JSON.stringify(calls.map(([name, args], i) => ({ id: `c${i}`, name, arguments: JSON.stringify(args) }))),
      JSON.stringify(calls.map(([, , output], i) => ({ id: `c${i}`, output }))),
      JSON.stringify({ kind: outcome }),
      at,
      searches,
    )
    .run();

const review = (n: number, at: number, verdict: string | null, kept: object, applied = 1) =>
  env.DB.prepare("INSERT INTO skill_coding_job_reviews (skill_coding_job_id, n, verdict, review, applied, usd, at) VALUES ('p1', ?, ?, ?, ?, 0, ?)")
    .bind(n, verdict, JSON.stringify(kept), applied, at)
    .run();

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM skill_coding_jobs").run();
});

describe("how a coding job goes on", () => {
  it("tells what was asked", async () => {
    await job("waiting_owner");
    const args = { question: "なんもん/だす？", choices: ["さんもん", "ごもん"] };
    await turn(1, 20, [["ask_question", args, "ぬいに質問を渡しました。"], ["read_file", { path: "skill.rb" }, "質問の答えを待つので、このツールは実行しませんでした。要るなら、もう一度呼んでください。"]], "question");
    expect((await read("p1")).steps).toEqual([{ kind: "turn", n: 1, at: 20, did: ["「なんもんだす？」と聞いた"] }]);
  });

  it("tells what each turn did and what the reviews said, in order", async () => {
    await job("running");
    await turn(1, 20, [["write_file", { path: "skill.rb", content: "x" }, "書きました。"], ["check_syntax", { path: "skill.rb" }, "構文エラー:\nx"]], "continue", 2);
    await turn(2, 30, [["simulate", { scenario: "scenarios/a.json" }, '{"ok":false,"error":"x","events":[]}'], ["fetch_page", { url: "https://example.com/" }, "エラー: なし"], ["github_read", { repo: "a/b", ref: "", path: "x.rb", start_line: 1 }, "x"]]);
    // The review wrote what to fix over the output of submit.
    await turn(3, 40, [["submit", { summary: "s", seconds: 1 }, "レビューで、直すように言われました"]], "submitted");
    await review(1, 40, "fix", { verdict: "fix", reasons: ["`say`が長い"] });
    await turn(4, 50, [["submit", { summary: "s", seconds: 1 }, "エラー: 構文"]]);
    const { steps, ...rest } = await read("p1");
    expect(rest).toEqual({
      name: "ひかる",
      state: "running",
      createdAt: 10,
      endedAt: null,
      requestHtml: "<p><strong>赤</strong>く光る</p>\n",
      now: "考えている",
      result: null,
      skill: null,
    });
    expect(steps).toEqual([
      { kind: "turn", n: 1, at: 20, did: ["インターネットで2回調べた", "skill.rb を書いた", "skill.rb の構文を調べた（うまくいかなかった）"] },
      {
        kind: "turn",
        n: 2,
        at: 30,
        did: ["シミュレーターでためした（scenarios/a.json）（うまくいかなかった）", "ページを読んだ（https://example.com/）（うまくいかなかった）", "GitHubのファイルを読んだ（a/b の x.rb）"],
      },
      { kind: "turn", n: 3, at: 40, did: ["わざをレビューに出した"] },
      { kind: "review", n: 1, at: 40, verdict: "fix", reasonsHtml: expect.stringContaining("<code>say</code>") },
      { kind: "turn", n: 4, at: 50, did: ["わざをレビューに出した（うまくいかなかった）"] },
    ]);
  });

  it("tells what the job is at now, until it is over", async () => {
    await job("queued");
    const now = async (state: string, doing: [name: string, args: object] | null = null) => {
      await env.DB.prepare("UPDATE skill_coding_jobs SET state = ?, doing = ?")
        .bind(state, doing && JSON.stringify({ name: doing[0], arguments: JSON.stringify(doing[1]) }))
        .run();
      return (await read("p1")).now;
    };
    expect(await now("queued")).toBe("はじまるのを待っている");
    expect(await now("running")).toBe("考えている");
    expect(await now("running", ["write_file", { path: "skill.rb" }])).toBe("skill.rb を書いている");
    expect(await now("running", ["patch_file", { path: "notes.md" }])).toBe("notes.md を直している");
    expect(await now("running", ["simulate", { scenario: "scenarios/a.json" }])).toBe("シミュレーターでためしている（scenarios/a.json）");
    expect(await now("running", ["submit", {}])).toBe("レビューに出す前に、わざをたしかめている");
    expect(await now("running", ["web_search", {}])).toBe("インターネットで調べている");
    expect(await now("running", ["fetch_page", { url: "https://example.com/" }])).toBe("ページを読んでいる（https://example.com/）");
    expect(await now("running", ["github_files", { repo: "a/b" }])).toBe("GitHubのファイルを探している（a/b）");
    expect(await now("running", ["github_read", { repo: "a/b", path: "x.rb" }])).toBe("GitHubのファイルを読んでいる（a/b の x.rb）");
    expect(await now("running", ["github_search", { repo: "a/b", query: "tally" }])).toBe("GitHubのコードを検索している（a/b: tally）");
    expect(await now("waiting_owner")).toBe("質問の答えを待っている");
    expect(await now("reviewing")).toBe("AIがレビューしている");
    // Also when the job ended in the middle of a call.
    for (const state of ["done", "failed", "needs_part", "stopped"]) expect(await now(state, ["simulate", {}])).toBeNull();
  });

  it("shows what the LLMs thought, while it is kept", async () => {
    await job("reviewing");
    await turn(1, 20, [["submit", {}, "受けとりました"]], "submitted");
    await review(1, 30, "pass", { verdict: "pass", reasons: [] });
    const trace: Trace = { model: "m", effort: null, prompt: "{}", input: null, thinking: "**ゆっくり**光らせる", said: null, searches: [], tokens: null, ms: 1 };
    await keepTrace(env.DB, "p1", "agent", 1, trace, 20);
    await keepTrace(env.DB, "p1", "reviewer", 1, { ...trace, thinking: null }, 30);
    const { steps } = await read("p1");
    expect(steps[0]).toMatchObject({ kind: "turn", thinkingHtml: "<p><strong>ゆっくり</strong>光らせる</p>\n" });
    expect(steps[1]).not.toHaveProperty("thinkingHtml");
  });

  it("leaves out the calls that did not run", async () => {
    await job("stopped");
    const skipped = "わざを出したので、このツールは実行しませんでした。";
    const stopped = "コーディングジョブが終わったので、このツールは実行しませんでした。";
    const args = { path: "skill.rb", scenario: "scenarios/a.json" };
    await turn(1, 20, [["submit", {}, "エラー: 構文"], ["submit", {}, "受けとりました"], ["write_file", args, skipped], ["submit", {}, skipped]], "submitted");
    await turn(2, 30, [["write_file", args, "書きました。"], ["simulate", args, stopped]]);
    await turn(3, 40, [["simulate", args, "コーディングジョブが終わったので、シミュレーターは動かしませんでした。"]]);
    expect((await read("p1")).steps).toEqual([
      { kind: "turn", n: 1, at: 20, did: ["わざをレビューに出した（うまくいかなかった）", "わざをレビューに出した"] },
      { kind: "turn", n: 2, at: 30, did: ["skill.rb を書いた"] },
      { kind: "turn", n: 3, at: 40, did: [] },
    ]);
  });

  it("gives the skill as the job saved it, also after a newer version", async () => {
    const skills = new NuiSkills(env.DB, "nunui-p");
    const input = { name: "ひかる", summary: "赤く光る", source: "a = 1", seconds: 1 };
    const saved = await skills.save(input);
    await skills.save({ ...input, summary: "青く光る", source: "a = 2" });
    await job("done", { kind: "saved", skillId: saved.id, version: 1, state: "trial" });
    expect((await read("p1")).skill).toEqual({ number: 1, summary: "赤く光る", source: "a = 1" });
  });

  it("does not take the skill before its review for the end, and leaves out a review that was not used", async () => {
    await job("reviewing", { kind: "submitted", summary: "s", seconds: 1, source: "secret" });
    await review(1, 20, "pass", { verdict: "pass", reasons: [] }, 0);
    const got = await read("p1");
    expect(got).toMatchObject({ state: "reviewing", result: null, skill: null, steps: [] });
  });

  it("tells why a job ended without a skill, and that there is no such job", async () => {
    await job("failed", { kind: "limit", limit: "usd" });
    expect((await read("p1")).result).toEqual({ kind: "limit", limit: "usd" });
    expect((await progress("none")).status).toBe(404);
  });
});
