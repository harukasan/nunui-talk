import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import "./tables";
import { storedSkills } from "../src/models/skills/lookup";
import { skillStore } from "../src/models/skills/store";

// One flow, in the order that production goes through it.

const former = env.SKILLS.getByName("skills");
const VERSIONS = 40;
const mrb = (n: number) => new Uint8Array([0x52, 0x49, 0x54, 0x45, 0, 255, n]);

// The tables as the Durable Object made them before, with two skills: one with
// more versions than one statement writes, and one of a nui without a certificate.
const fill = () =>
  runInDurableObject(former, (_, { storage: { sql } }) => {
    sql.exec(`CREATE TABLE skills (
      id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, name TEXT NOT NULL,
      summary TEXT NOT NULL, state TEXT NOT NULL, active_version INTEGER NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (device_id, name))`);
    sql.exec(`CREATE TABLE skill_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, skill_id INTEGER NOT NULL, number INTEGER NOT NULL,
      source TEXT NOT NULL, seconds INTEGER NOT NULL, needs TEXT NOT NULL, review TEXT, note TEXT,
      created_at INTEGER NOT NULL, UNIQUE (skill_id, number))`);
    sql.exec(`CREATE TABLE codes (
      id TEXT NOT NULL, picoruby TEXT NOT NULL, version_id INTEGER NOT NULL, bytes BLOB NOT NULL,
      seconds INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (id, version_id))`);
    sql.exec("INSERT INTO skills VALUES (3, 'nunui-1', 'ひかる', '光る', 'trial', 2, 10, 20), (7, '', 'うた', '歌う', 'stopped', 1, 30, 40)");
    for (let n = 1; n <= VERSIONS; n++) {
      sql.exec("INSERT INTO skill_versions VALUES (?, 3, ?, ?, ?, '[]', NULL, ?, ?)", n, n, `a = ${n}\n`, n, n === 2 ? "二" : null, 100 + n);
      sql.exec("INSERT INTO codes VALUES (?, 'rev', ?, ?, ?, ?)", `code-${n}`, n, mrb(n), n, 100 + n);
    }
    sql.exec("INSERT INTO skill_versions VALUES (50, 7, 1, 'b = 1', 5, '[]', NULL, NULL, 30)");
  });

const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

it("moves the skills of the Durable Object to D1 when they are first used", async () => {
  await fill();

  // While D1 cannot be written, nothing is moved, and it is tried again.
  await env.DB.prepare("ALTER TABLE skill_codes RENAME TO away").run();
  await expect(skillStore(env).all()).rejects.toThrow("skill_codes");
  await env.DB.prepare("ALTER TABLE away RENAME TO skill_codes").run();
  expect(await count("skills")).toBe(0);

  expect(await storedSkills(env).usable("nunui-1")).toEqual([{ name: "ひかる", summary: "光る", seconds: 2 }]);
  const store = skillStore(env);
  const [song, light] = await store.all();
  expect(song).toEqual(
    expect.objectContaining({ id: 7, deviceId: "", name: "うた", state: "stopped", activeVersion: 1, createdAt: 30, updatedAt: 40 }),
  );
  expect(light).toEqual({
    id: 3,
    deviceId: "nunui-1",
    name: "ひかる",
    state: "trial",
    activeVersion: 2,
    createdAt: 10,
    updatedAt: 20,
    deletedAt: null,
    version: { id: 2, skillId: 3, number: 2, summary: "光る", source: "a = 2\n", args: [], seconds: 2, note: "二", review: null, createdAt: 102 },
  });
  expect((await store.versions(3)).length).toBe(VERSIONS);
  expect(await count("skill_codes")).toBe(VERSIONS);
  expect(await store.code("nunui-1", "code-40")).toEqual({ id: "code-40", picoruby: "rev", versionId: 40, bytes: mrb(40), seconds: 40 });

  // New ones go on from the numbers that were moved.
  const next = await store.save({ deviceId: "nunui-1", name: "ひかる", summary: "もっと光る", source: "c = 1\n", seconds: 1 });
  expect(next.activeVersion).toBe(VERSIONS + 1);
  expect(next.version.id).toBe(51);
  expect((await store.save({ deviceId: "nunui-1", name: "あたらしい", summary: "n", source: "d = 1\n", seconds: 1 })).id).toBeGreaterThan(7);

  // A move that stopped after D1 was written, before it was marked, is done
  // again, and leaves what has changed since.
  await former.move();
  await runInDurableObject(former, (_, { storage }) => storage.kv.delete("moved"));
  await former.move();
  expect((await store.get("nunui-1", "ひかる"))?.version.summary).toBe("もっと光る");
  expect(await count("skill_versions")).toBe(VERSIONS + 3);
});
