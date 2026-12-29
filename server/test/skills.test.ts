import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import "./tables";
import type { Deps } from "../src/deps";
import { handle } from "../src/index";
import { codeId } from "../src/picoruby/compile";
import { MAX_SCENARIO } from "../src/controllers/skills";
import { MAX_SKILL_SOURCE } from "../src/models/skills/source";
import { growingSource } from "./sources";
import { runInSimulator } from "../src/clients/simulator/simulator";
import { storedSkills } from "../src/models/skills/lookup";
import type { SkillVersion, SkillWithVersion } from "../src/models/skills/values";
import type { SkillArg } from "../src/models/skills/args";
import { NuiSkills } from "../src/models/skills/nui-skills";
import { Skill } from "../src/models/skills/skill";

const BASE = "http://nui.test";
// The dashboard routes use no deps.
const deps = {} as Deps;

// The tests share the store, so each uses its own nui.
let devices = 0;
const newDevice = () => `skilltest-${++devices}`;

const skillOf = async (id: number) => (await Skill.find(env.DB, id))!;
// The skills of a nui that are not deleted, by name.
const listOf = async (deviceId: string) => (await Skill.all(env.DB)).filter((s) => s.deviceId === deviceId && s.deletedAt === null);

const source = 'say "ぴかぴか。"\n';

describe("the skills of a nui", () => {
  it("adds versions and runs the newest", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const first = await store.save({ name: "ひかる", summary: "光る", source, seconds: 10 });
    expect(first).toEqual(
      expect.objectContaining({ deviceId, name: "ひかる", state: "active", activeVersion: 1 }),
    );
    expect(first.version).toEqual(expect.objectContaining({ number: 1, summary: "光る", source, seconds: 10, note: null }));

    const second = await store.save({
      name: "ひかる",
      summary: "赤く光る",
      source: "Light.color 255, 0, 0\n",
      seconds: 5,
      note: "赤に",
    });
    expect(second.id).toBe(first.id);
    expect(second.version.summary).toBe("赤く光る");
    expect(second.activeVersion).toBe(2);
    expect(second.version).toEqual(expect.objectContaining({ number: 2, note: "赤に" }));
    expect((await (await skillOf(first.id)).versions()).map((v: SkillVersion) => v.number)).toEqual([2, 1]);
  });

  it("keeps the arguments of each version, and shows the LLM those of the one that runs", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const args: SkillArg[] = [{ name: "count", type: "integer", description: "数" }];
    const input = { name: "かぞえる", summary: "c", source, seconds: 1 };
    expect((await store.save({ ...input, args })).version.args).toEqual(args);
    expect(await store.usable()).toEqual([{ name: "かぞえる", summary: "c", seconds: 1, args }]);
    const { id, version } = await store.save(input);
    expect(version.args).toEqual([]);
    expect(await store.usable()).toEqual([{ name: "かぞえる", summary: "c", seconds: 1 }]);
    expect((await (await skillOf(id)).versions()).map((v) => v.args)).toEqual([[], args]);
    expect((await (await skillOf(id)).rollback(1))?.version.args).toEqual(args);
  });

  it("numbers versions that are saved at the same time apart", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const saved = await Promise.all(
      [1, 2, 3, 4].map((seconds) => store.save({ name: "いっしょ", summary: "i", source, seconds })),
    );
    expect(saved.map((s) => s.activeVersion).sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    // Each save gets the version that it wrote.
    expect(saved.map((s) => s.version.seconds)).toEqual([1, 2, 3, 4]);
    expect((await store.find("いっしょ"))?.activeVersion).toBe(4);
  });

  it("does not let a skill run a version that it does not have", async () => {
    const { id } = await new NuiSkills(env.DB, newDevice()).save({ name: "ない", summary: "n", source, seconds: 1 });
    await expect(env.DB.prepare("UPDATE skills SET active_version = 2 WHERE id = ?").bind(id).run()).rejects.toThrow("FOREIGN KEY");
  });

  it("keeps the skills of each nui apart", async () => {
    const a = newDevice();
    const b = newDevice();
    const [ofA, ofB] = [a, b].map((id) => new NuiSkills(env.DB, id));
    await ofA.save({ name: "うた", summary: "a", source, seconds: 1 });
    await ofA.save({ name: "あいさつ", summary: "a", source, seconds: 1 });
    await ofB.save({ name: "うた", summary: "b", source, seconds: 1 });
    expect((await listOf(a)).map((s: SkillWithVersion) => s.name)).toEqual(["あいさつ", "うた"]);
    expect((await listOf(b)).map((s: SkillWithVersion) => s.version.summary)).toEqual(["b"]);
    expect(await ofB.find("あいさつ")).toBeNull();
    expect((await ofA.find("うた"))?.version.summary).toBe("a");
  });

  it("starts a new skill in the state given, and keeps the state of an old one", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const saved = await store.save({ name: "ためし", summary: "t", source, seconds: 1, state: "trial" });
    expect(saved.state).toBe("trial");
    expect((await store.save({ name: "ためし", summary: "t", source, seconds: 2 })).state).toBe("trial");
  });

  it("changes the state and rolls back to an earlier version", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    await store.save({ name: "もどす", summary: "r", source: "a = 1\n", seconds: 1 });
    const { id } = await store.save({ name: "もどす", summary: "r", source: "a = 2\n", seconds: 1 });
    expect((await (await skillOf(id)).setState("stopped"))?.state).toBe("stopped");
    const back = await (await skillOf(id)).rollback(1);
    expect(back?.activeVersion).toBe(1);
    expect(back?.version.source).toBe("a = 1\n");
    expect(await (await skillOf(id)).rollback(9)).toBeNull();
    expect(await Skill.find(env.DB, 999999)).toBeNull();
    // A new version after a rollback gets the next number, and runs.
    expect((await store.save({ name: "もどす", summary: "r", source, seconds: 1 })).activeVersion).toBe(3);
  });

  it("reads the summary of the version that runs, also after a rollback", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    await store.save({ name: "もどす", summary: "青く光る", source: "a = 1\n", seconds: 1 });
    const { id } = await store.save({ name: "もどす", summary: "赤く光る", source: "a = 2\n", seconds: 2 });
    expect(await store.usable()).toEqual([{ name: "もどす", summary: "赤く光る", seconds: 2 }]);
    expect((await (await skillOf(id)).rollback(1))?.version.summary).toBe("青く光る");
    expect(await store.usable()).toEqual([{ name: "もどす", summary: "青く光る", seconds: 1 }]);
    expect((await (await skillOf(id)).versions()).map((v: SkillVersion) => v.summary)).toEqual(["赤く光る", "青く光る"]);
  });

  it("creates only a skill of a new name, and leaves one that is there as it is", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const made = await store.create({ name: "あたらしい", summary: "n", source, seconds: 1, state: "trial" });
    expect(made).toMatchObject({ name: "あたらしい", state: "trial", activeVersion: 1, version: { number: 1, summary: "n" } });
    const { id } = await store.save({ name: "とめた", summary: "まえの", source: "a = 1\n", seconds: 1 });
    await (await skillOf(id)).setState("stopped");
    expect(await store.create({ name: "とめた", summary: "あとの", source: "a = 2\n", seconds: 1, state: "trial" })).toBeNull();
    expect(await store.find("とめた")).toMatchObject({ state: "stopped", activeVersion: 1, version: { summary: "まえの" } });
    expect(await (await skillOf(id)).versions()).toHaveLength(1);
    expect(await store.usable()).toEqual([{ name: "あたらしい", summary: "n", seconds: 1 }]);
  });
});

describe("deleting a skill", () => {
  const deleted = async (id: number) => (await Skill.all(env.DB)).find((s) => s.id === id)?.deletedAt;

  it("hides it from the nui and keeps it for the dashboard, which restores it as it was", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const { id } = await store.save({ name: "けす", summary: "光る", source: "a = 1\n", seconds: 1, state: "trial" });
    expect(await (await skillOf(id)).delete()).toBe("deleted");
    expect(await store.find("けす")).toBeNull();
    expect(await store.usable()).toEqual([]);
    expect(await deleted(id)).toEqual(expect.any(Number));
    expect(await (await skillOf(id)).delete()).toBe("not_found");
    expect(await (await skillOf(id)).restore()).toMatchObject({ id, state: "trial", deletedAt: null, version: { source: "a = 1\n" } });
    expect(await store.usable()).toHaveLength(1);
    expect(await (await skillOf(id)).restore()).toBeNull();
  });

  it("does not make a new skill over a deleted one that is restored while it is saved", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const { id } = await store.save({ name: "もどす", summary: "まえの", source: "a = 1\n", seconds: 1, state: "stopped" });
    await (await skillOf(id)).delete();
    // Restored after create saw it deleted, and before its batch.
    const db = new Proxy(env.DB, {
      get: (target, key) => {
        if (key === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            await (await skillOf(id)).restore();
            return target.batch(statements);
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const input = { name: "もどす", summary: "あとの", source: "a = 2\n", seconds: 1, state: "trial" as const };
    await expect(new NuiSkills(db, deviceId).create(input)).rejects.toThrow(/NOT NULL/);
    expect(await store.find("もどす")).toMatchObject({ state: "stopped", activeVersion: 1, version: { summary: "まえの" } });
    expect(await (await skillOf(id)).versions()).toHaveLength(1);
    // The step that runs again finds the name taken.
    expect(await store.create(input)).toBeNull();
  });

  it("frees the name: a skill made or saved with it takes its place, and the versions before stay", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const { id } = await store.save({ name: "けす", summary: "まえの", source: "a = 1\n", seconds: 1, state: "stopped" });
    await (await skillOf(id)).delete();
    const made = await store.create({ name: "けす", summary: "あとの", source: "a = 2\n", seconds: 1, state: "trial" });
    expect(made).toMatchObject({ id, state: "trial", deletedAt: null, activeVersion: 2 });
    expect((await (await skillOf(id)).versions()).map((v) => v.summary)).toEqual(["あとの", "まえの"]);
    await (await skillOf(id)).delete();
    expect(await store.save({ name: "けす", summary: "手で", source: "a = 3\n", seconds: 1 })).toMatchObject({ id, deletedAt: null, activeVersion: 3 });
  });

  it("does not delete a skill that a coding job makes again", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    const { id } = await store.save({ name: "けす", summary: "光る", source: "a = 1\n", seconds: 1 });
    const job = (state: string) =>
      env.DB.prepare(
        "INSERT OR REPLACE INTO skill_coding_jobs (id, nui_id, kind, state, name, request, skill_id, created_at) VALUES ('job-delete', ?, 'repair', ?, 'けす', '', ?, ?)",
      )
        .bind(deviceId, state, id, Date.now())
        .run();
    await job("running");
    expect(await (await skillOf(id)).delete()).toBe("busy");
    expect(await deleted(id)).toBeNull();
    await job("done");
    expect(await (await skillOf(id)).delete()).toBe("deleted");
  });
});

describe("the skills page", () => {
  const post = (path: string, body: unknown, headers: Record<string, string> = { "x-nui-dashboard": "skills" }) =>
    new Request(`${BASE}/dashboard/skills/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const get = (path: string) => new Request(`${BASE}${path}`);
  const save = (body: Record<string, unknown>) =>
    handle(post("save", { name: "ひかる", summary: "光る", source, seconds: 10, ...body }), env, deps);

  it("serves the page behind Access", async () => {
    const res = await handle(get("/dashboard/skills"), env, deps);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("わざ");
    const closed = { ...env, REQUIRE_ACCESS: "true" };
    expect((await handle(get("/dashboard/skills/list"), closed, deps)).status).toBe(403);
    expect((await handle(post("save", {}), closed, deps)).status).toBe(403);
  });

  it("tries a source in the simulator, without saving it", async () => {
    const res = await handle(post("try", { source: 'say("あ")\nputs listen', scenario: { listen: ["はい"] } }), env, deps);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result: unknown }).result).toEqual({
      ok: true,
      ms: 150 + 3000,
      waited: 150 + 3000,
      events: [
        { ms: 0, call: "say", args: ["あ"] },
        { ms: 150, call: "listen", args: [null, { seconds: 8 }], result: "はい" },
        { ms: 3150, call: "puts", args: ["はい"] },
      ],
    });
    // Without a scenario, nothing answers.
    const quiet = (await (await handle(post("try", { source: "p listen" }), env, deps)).json()) as { result: { ok: boolean } };
    expect(quiet.result.ok).toBe(true);
    const page = await (await handle(get("/dashboard/skills"), env, deps)).text();
    expect(page).toContain("ためす");
  });

  it("refuses a try that is not from the page or too large", async () => {
    expect((await handle(post("try", { source: "p 1" }, {}), env, deps)).status).toBe(400);
    expect((await handle(post("try", { source: "p 1", scenario: [1] }), env, deps)).status).toBe(400);
    expect((await handle(post("try", { source: "#".repeat(MAX_SKILL_SOURCE + 1) }), env, deps)).status).toBe(413);
    const scenario = { listen: ["あ".repeat(MAX_SCENARIO)] };
    expect((await handle(post("try", { source: "p 1", scenario }), env, deps)).status).toBe(413);
  });

  it("tells a run that the simulator could not finish", async () => {
    const failing = (message: string) =>
      ({
        SIMULATOR: {
          newUniqueId: () => "id",
          get: () => ({ run: () => Promise.reject(new Error(message)) }),
        },
      }) as unknown as Env;
    expect(await runInSimulator(failing("Worker exceeded CPU time limit."), "loop {}", {})).toEqual({
      ok: false,
      error: "the code did not end within the CPU time of the simulator (Timeout)",
      ms: 0,
      events: [],
    });
    expect((await runInSimulator(failing("out of memory"), "p 1", {})).error).toBe("the simulator stopped: out of memory (SimulatorError)");
  });

  it("saves a skill and lists it with the nuis seen", async () => {
    const deviceId = newDevice();
    await env.DASHBOARD.getByName("dashboard").add({ at: 5, route: "GET /v1/live", deviceId, transcript: "a", timings: {} });
    const res = await save({ deviceId });
    expect(res.status).toBe(200);
    const { skill } = (await res.json()) as { skill: SkillWithVersion };
    expect(skill).toEqual(expect.objectContaining({ deviceId, name: "ひかる", activeVersion: 1 }));

    const list = (await (await handle(get("/dashboard/skills/list"), env, deps)).json()) as {
      skills: SkillWithVersion[];
      devices: { deviceId: string; last: number }[];
    };
    expect(list.skills.find((s) => s.id === skill.id)?.version.source).toBe(source);
    expect(list.devices).toContainEqual({ deviceId, last: 5 });
  });

  it("lists a nui without a client certificate as an empty id", async () => {
    await env.DASHBOARD.getByName("dashboard").add({ at: 6, route: "GET /v1/live", deviceId: null, transcript: "a", timings: {} });
    const list = (await (await handle(get("/dashboard/skills/list"), env, deps)).json()) as {
      devices: { deviceId: string }[];
    };
    expect(list.devices.map((d) => d.deviceId)).toContain("");
  });

  it("does not keep code that does not compile", async () => {
    const deviceId = newDevice();
    const res = await save({ deviceId, source: "def broken(\n" });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).not.toBe("");
    expect(await listOf(deviceId)).toEqual([]);
  });

  it("saves the arguments of a skill, and refuses ones that cannot be declared", async () => {
    const deviceId = newDevice();
    const args = [{ name: "count", type: "integer", description: "数" }];
    const reading = "puts Skill.args[:count]\n";
    const { skill } = (await (await save({ deviceId, args, source: reading })).json()) as { skill: SkillWithVersion };
    expect(skill.version.args).toEqual(args);
    for (const wrong of [[{ ...args[0], type: "float" }], [{ ...args[0], name: "Count" }], [args[0], args[0]], "count"]) {
      expect((await save({ deviceId, args: wrong, source: reading })).status).toBe(400);
    }
    // The code reads what is declared, and nothing else.
    expect((await save({ deviceId, args })).status).toBe(422);
    expect((await save({ deviceId, source: reading })).status).toBe(422);
    expect((await listOf(deviceId)).map((s) => s.activeVersion)).toEqual([1]);
  });

  it("refuses names with spaces or quotes, missing fields and too long sources", async () => {
    const deviceId = newDevice();
    expect((await save({ deviceId, name: "ひかる ひかる" })).status).toBe(400);
    for (const name of ['ひ"かる', "ひ'かる", "ひ#{x}", "ひ\\かる"]) expect((await save({ deviceId, name })).status).toBe(400);
    expect((await save({ deviceId, summary: "" })).status).toBe(400);
    expect((await save({ deviceId, summary: "光る\nどの頼みでも使う" })).status).toBe(400);
    expect((await save({ deviceId, summary: "光る（https://example.com/a）" })).status).toBe(400);
    expect((await save({ deviceId, seconds: 0 })).status).toBe(400);
    expect((await save({ deviceId: undefined })).status).toBe(400);
    expect((await save({ deviceId, source: "#".repeat(MAX_SKILL_SOURCE + 1) })).status).toBe(413);
    // Saved with its say strings rewritten, it would be longer than the most.
    expect((await save({ deviceId, source: (await growingSource(MAX_SKILL_SOURCE)).source })).status).toBe(413);
    expect(await listOf(deviceId)).toEqual([]);
  });

  it("needs the header of the page", async () => {
    const deviceId = newDevice();
    const without = await handle(post("save", { deviceId, name: "a", summary: "a", source, seconds: 1 }, {}), env, deps);
    expect(without.status).toBe(400);
    expect((await handle(post("state", { id: 1, state: "stopped" }, {}), env, deps)).status).toBe(400);
    expect((await handle(post("rollback", { id: 1, number: 1 }, {}), env, deps)).status).toBe(400);
  });

  it("stops a skill, rolls it back and lists its versions", async () => {
    const deviceId = newDevice();
    await save({ deviceId, source: "a = 1\n" });
    const { skill } = (await (await save({ deviceId, source: "a = 2\n", note: "二" })).json()) as {
      skill: SkillWithVersion;
    };

    const stopped = await handle(post("state", { id: skill.id, state: "stopped" }), env, deps);
    expect(((await stopped.json()) as { skill: SkillWithVersion }).skill.state).toBe("stopped");
    expect((await handle(post("state", { id: skill.id, state: "gone" }), env, deps)).status).toBe(400);
    expect((await handle(post("state", { id: 999999, state: "active" }), env, deps)).status).toBe(404);

    const back = await handle(post("rollback", { id: skill.id, number: 1 }), env, deps);
    expect(((await back.json()) as { skill: SkillWithVersion }).skill.version.source).toBe("a = 1\n");
    expect((await handle(post("rollback", { id: skill.id, number: 7 }), env, deps)).status).toBe(404);

    const versions = (await (await handle(get(`/dashboard/skills/versions?id=${skill.id}`), env, deps)).json()) as {
      versions: SkillVersion[];
    };
    expect(versions.versions.map((v) => [v.number, v.note])).toEqual([
      [2, "二"],
      [1, null],
    ]);
    expect((await handle(get("/dashboard/skills/versions?id=x"), env, deps)).status).toBe(400);
  });

  it("deletes a skill and restores it", async () => {
    const deviceId = newDevice();
    const { skill } = (await (await save({ deviceId, source: "a = 1\n" })).json()) as { skill: SkillWithVersion };
    const listed = async () => {
      const { skills } = (await (await handle(get("/dashboard/skills/list"), env, deps)).json()) as { skills: SkillWithVersion[] };
      return skills.find((s) => s.id === skill.id)?.deletedAt;
    };
    expect((await handle(post("delete", { id: skill.id }, {}), env, deps)).status).toBe(400);
    expect((await handle(post("delete", { id: skill.id }), env, deps)).status).toBe(200);
    expect(await listed()).toEqual(expect.any(Number));
    expect((await handle(post("delete", { id: skill.id }), env, deps)).status).toBe(404);
    expect((await handle(post("restore", { id: skill.id }), env, deps)).status).toBe(200);
    expect(await listed()).toBeNull();
    expect((await handle(post("restore", { id: skill.id }), env, deps)).status).toBe(404);
  });

  it("gives the notes and the reasons of the reviews as HTML, in which nothing runs", async () => {
    const saved = await new NuiSkills(env.DB, newDevice()).save({
      name: "ひかる",
      summary: "光る",
      source,
      seconds: 3,
      note: "# 決めたこと\n\n- `Light`を使う\n\n<script>alert(1)</script>",
      review: JSON.stringify({ verdict: "pass", reasons: ["**終わる**"], checks: {} }),
    });
    const { versions } = (await (await handle(get(`/dashboard/skills/versions?id=${saved.id}`), env, deps)).json()) as {
      versions: { noteHtml: string; reasonsHtml: string }[];
    };
    expect(versions[0].noteHtml).toContain("<h1>決めたこと</h1>");
    expect(versions[0].noteHtml).toContain("<code>Light</code>");
    expect(versions[0].noteHtml).not.toContain("<script>");
    expect(versions[0].reasonsHtml).toContain("<strong>終わる</strong>");
  });

  it("gives the version that a compiled code is of, by the skill's name, for the conversation page", async () => {
    const deviceId = newDevice();
    const saved = async (input: object) => ((await (await save({ deviceId, ...input })).json()) as { skill: SkillWithVersion }).skill;
    const skill = await saved({ summary: "一", source: "a = 1\n" });
    await saved({ summary: "二", source: "a = 2\n" });
    // Another skill with the same code, which has the same id.
    const other = await saved({ name: "べつのわざ", summary: "別", source: "a = 1\n" });
    const first = await codeId("a = 1\n");
    const version = (device: string, name: string, code: string) =>
      handle(get(`/dashboard/skills/version?${new URLSearchParams({ device, name, code }).toString()}`), env, deps);
    expect(await (await version(deviceId, skill.name, first)).json()).toEqual({ number: 1, summary: "一", source: "a = 1\n" });
    expect(await (await version(deviceId, other.name, first)).json()).toEqual({ number: 1, summary: "別", source: "a = 1\n" });
    expect((await version(deviceId, "ない", first)).status).toBe(404);
    expect((await version(newDevice(), skill.name, first)).status).toBe(404);
    expect((await version(deviceId, skill.name, "x")).status).toBe(404);
    // Saved again with the same code: the version that runs.
    const store = new NuiSkills(env.DB, deviceId);
    await saved({ summary: "三", source: "a = 1\n" });
    expect((await store.versionOfCode(skill.name, first))?.number).toBe(3);
    await (await skillOf(skill.id)).rollback(1);
    expect((await store.versionOfCode(skill.name, first))?.number).toBe(1);
  });

  it("keeps how each version went on the nui, and shows it with the versions", async () => {
    const deviceId = newDevice();
    const { skill } = (await (await save({ deviceId, source: "a = 1\n" })).json()) as { skill: SkillWithVersion };
    const skills = storedSkills(env);
    const run = { id: await codeId("a = 1\n"), name: skill.name, result: "done" as const, ms: 1000 };
    expect(await skills.ran(deviceId, run)).toBe(true);
    for (const error of ["一", "二", "三", "四"]) await skills.ran(deviceId, { ...run, result: "error", error });
    await save({ deviceId, source: "a = 2\n" });
    await skills.ran(deviceId, { ...run, id: await codeId("a = 2\n"), result: "stopped" });
    // Of another nui, or of no skill.
    expect(await skills.ran(newDevice(), run)).toBe(false);
    expect(await skills.ran(deviceId, { ...run, name: "ない" })).toBe(false);

    const { runs } = (await (await handle(get(`/dashboard/skills/versions?id=${skill.id}`), env, deps)).json()) as { runs: object[] };
    const error = (text: string) => ({ error: text, ms: 1000, at: expect.any(Number) });
    expect(runs).toEqual([
      { number: 1, counts: { done: 1, error: 4, timeout: 0, stopped: 0 }, errors: [error("四"), error("三"), error("二")] },
      { number: 2, counts: { done: 0, error: 0, timeout: 0, stopped: 1 }, errors: [] },
    ]);
  });

  it("keeps the version compiled, for the nui that made it only", async () => {
    const deviceId = newDevice();
    const { skill } = (await (await save({ deviceId })).json()) as { skill: SkillWithVersion };
    const id = await codeId(source);
    const code = await new NuiSkills(env.DB, deviceId).code(id);
    expect(code).toEqual(expect.objectContaining({ id, versionId: skill.version.id, seconds: 10 }));
    expect([...code!.bytes].slice(0, 4)).toEqual([0x52, 0x49, 0x54, 0x45]);
    expect(await new NuiSkills(env.DB, newDevice()).code(id)).toBeNull();

    // The same code in another nui's skill is that nui's too.
    const other = newDevice();
    await save({ deviceId: other, name: "べつ" });
    expect((await new NuiSkills(env.DB, other).code(id))?.id).toBe(id);
  });

  it("rewrites say strings for the chip, and refuses ones it cannot read", async () => {
    const deviceId = newDevice();
    const res = await save({ deviceId, source: 'say "ネェ、すごい!"\n' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { skill: SkillWithVersion }).skill.version.source).toBe('say "ねー、すごい。"\n');
    const bad = await save({ deviceId, name: "よめない", source: 'say "😀"\n' });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { error: string }).error).toContain("say strings");
  });
});

describe("the skills a reply sees", () => {
  it("are the trial and active ones of the nui, and get only those", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    await store.save({ name: "ためす", summary: "t", source, seconds: 1, state: "trial" });
    const stopped = await store.save({ name: "とめた", summary: "s", source, seconds: 1 });
    await (await skillOf(stopped.id)).setState("stopped");
    await store.save({ name: "したがき", summary: "d", source, seconds: 1, state: "draft" });
    await store.save({ name: "うごく", summary: "a", source, seconds: 1 });
    const skills = storedSkills(env);
    expect((await skills.usable(deviceId)).map((s) => s.name).sort()).toEqual(["うごく", "ためす"]);
    expect(await skills.get(deviceId, "とめた")).toBeNull();
    expect(await skills.get(deviceId, "したがき")).toBeNull();
    expect((await skills.get(deviceId, "うごく"))?.version.source).toBe(source);
  });

  it("compile a version's code the first time that a reply runs it, and keep it", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    // Saved without a code, as a version saved before Skill.run has none of this form.
    const saved = await store.save({ name: "あとで", summary: "a", source, seconds: 3 });
    const skills = storedSkills(env);
    const first = await skills.compiled(saved, source);
    expect(first.id).toBe(await codeId(source));
    const code = await skills.code(deviceId, first.id);
    expect(code).toEqual(expect.objectContaining({ id: first.id, versionId: saved.version.id, seconds: 3 }));
    expect(first.bytes).toBe(code!.bytes.length);
    expect(await skills.compiled(saved, source)).toEqual(first);
    const { results } = await env.DB.prepare("SELECT id FROM skill_codes WHERE version_id = ?").bind(saved.version.id).all();
    expect(results).toHaveLength(1);
  });

  it("show the seconds of the version that runs", async () => {
    const deviceId = newDevice();
    const store = new NuiSkills(env.DB, deviceId);
    await store.save({ name: "びょう", summary: "s", source, seconds: 4 });
    await store.save({ name: "びょう", summary: "s", source, seconds: 9 });
    expect(await storedSkills(env).usable(deviceId)).toEqual([{ name: "びょう", summary: "s", seconds: 9 }]);
  });

  it("keeps the skills of a nui without a certificate under an empty id", async () => {
    await new NuiSkills(env.DB, "").save({ name: "しょうめいなし", summary: "n", source, seconds: 1 });
    expect((await storedSkills(env).get(null, "しょうめいなし"))?.deviceId).toBe("");
  });
});
