import { applyD1Migrations, env } from "cloudflare:test";
import { expect, it } from "vitest";
import { NuiSkills } from "../src/models/skills/nui-skills";
import { Skill } from "../src/models/skills/skill";

// D1 is migrated before the Worker is deployed: the Worker before 0006 then
// reads and writes the tables of 0006, next to the one after it, until it is
// gone. One flow, in the order that production goes through it.

const { DB_MIGRATIONS } = env as unknown as { DB_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
const before0006 = DB_MIGRATIONS.filter((m) => m.name < "0006");

// What the Worker before 0006 runs, as its store.ts wrote it.
const former = {
  save: (name: string, summary: string, source: string, now: number) =>
    env.DB.batch([
      env.DB.prepare("PRAGMA defer_foreign_keys = true"),
      env.DB.prepare(
        `INSERT INTO skills (nui_id, name, summary, state, active_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (nui_id, name) DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at`,
      ).bind("nunui-1", name, summary, "active", now, now),
      env.DB.prepare(
        `INSERT INTO skill_versions (skill_id, number, source, seconds, note, created_at)
         SELECT s.id, (SELECT COALESCE(MAX(number), 0) + 1 FROM skill_versions WHERE skill_id = s.id), ?, ?, ?, ?
         FROM skills s WHERE s.nui_id = ? AND s.name = ?`,
      ).bind(source, 1, null, now, "nunui-1", name),
      env.DB.prepare(
        `UPDATE skills SET active_version = (SELECT MAX(number) FROM skill_versions WHERE skill_id = skills.id)
         WHERE nui_id = ? AND name = ?`,
      ).bind("nunui-1", name),
    ]),
  rollback: (skillId: number, number: number) =>
    env.DB.prepare(
      `UPDATE skills SET active_version = ?1, updated_at = ?2
       WHERE id = ?3 AND EXISTS (SELECT 1 FROM skill_versions WHERE skill_id = ?3 AND number = ?1)`,
    )
      .bind(number, Date.now(), skillId)
      .run(),
  // The summaries that the conversation's LLM reads.
  usable: async () =>
    (
      await env.DB.prepare(
        `SELECT s.name, s.summary FROM skills s
         JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
         WHERE s.nui_id = ? AND s.state IN ('trial', 'active') ORDER BY s.name`,
      )
        .bind("nunui-1")
        .all()
    ).results,
};

const skillOf = async (id: number) => (await Skill.find(env.DB, id))!;
const tables = new NuiSkills(env.DB, "nunui-1");
const usable = async () => (await tables.usable()).map(({ name, summary }) => ({ name, summary })).sort((a, b) => (a.name < b.name ? -1 : 1));
const summaries = async (skillId: number) => (await (await skillOf(skillId)).versions()).map((v) => [v.number, v.summary]);

it("keeps what the Worker before 0006 and the one after it write readable to both", async () => {
  await applyD1Migrations(env.DB, before0006);
  await former.save("ひかる", "光る", "a = 1\n", 10);
  await applyD1Migrations(env.DB, DB_MIGRATIONS);
  const id = (await tables.find("ひかる"))!.id;

  // What the migration moved reads the same in both.
  expect(await former.usable()).toEqual([{ name: "ひかる", summary: "光る" }]);
  expect(await usable()).toEqual([{ name: "ひかる", summary: "光る" }]);

  // The Worker before writes the summary to the skill only.
  await former.save("ひかる", "もっと光る", "a = 2\n", 20);
  expect(await usable()).toEqual([{ name: "ひかる", summary: "もっと光る" }]);
  expect(await summaries(id)).toEqual([
    [2, "もっと光る"],
    [1, "光る"],
  ]);

  // The Worker after writes it to both, and keeps that of the version that
  // the Worker before wrote.
  await tables.save({ name: "ひかる", summary: "とても光る", source: "a = 3\n", seconds: 1 });
  expect(await former.usable()).toEqual([{ name: "ひかる", summary: "とても光る" }]);
  expect(await env.DB.prepare("SELECT number, summary FROM skill_versions WHERE skill_id = ? ORDER BY number").bind(id).raw()).toEqual([
    [1, "光る"],
    [2, "もっと光る"],
    [3, "とても光る"],
  ]);

  // A rollback of the Worker after brings back the summary for both.
  await (await skillOf(id)).rollback(2);
  expect(await former.usable()).toEqual([{ name: "ひかる", summary: "もっと光る" }]);
  expect(await usable()).toEqual([{ name: "ひかる", summary: "もっと光る" }]);

  // One of the Worker before keeps the skill's, as it did; the Worker after
  // reads the version's.
  await former.rollback(id, 1);
  expect(await former.usable()).toEqual([{ name: "ひかる", summary: "もっと光る" }]);
  expect(await usable()).toEqual([{ name: "ひかる", summary: "光る" }]);

  // A skill that the Worker after makes, and one that the Worker before makes.
  await tables.create({ name: "うた", summary: "歌う", source: "b = 1\n", seconds: 1, state: "trial" });
  await former.save("おどる", "踊る", "c = 1\n", 30);
  expect(await usable()).toEqual([
    { name: "うた", summary: "歌う" },
    { name: "おどる", summary: "踊る" },
    { name: "ひかる", summary: "光る" },
  ]);
  expect(await former.usable()).toEqual([
    { name: "うた", summary: "歌う" },
    { name: "おどる", summary: "踊る" },
    { name: "ひかる", summary: "もっと光る" },
  ]);
});
