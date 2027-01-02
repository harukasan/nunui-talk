import { applyD1Migrations, env } from "cloudflare:test";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { expect, it } from "vitest";
import { z } from "zod";
import { wikiDeps } from "../../src/jobs/wiki/deps";
import { writeWiki } from "../../src/jobs/wiki/pass";
import { writeEpisodes } from "../../src/models/memory/episodes";
import { People } from "../../src/models/speaker-identification/people";
import { costOf, Usage } from "../../src/usage";
import { EPISODES, type Episode, eventsOf } from "../memory/episodes";
import { NOTES } from "./notes";
import type { WikiEval } from "./result";

// Writes the Wiki from the made-up three years of evals/memory/episodes.ts and some
// notes, with the real model, for a person to read. Another model then checks each
// line against the talks and the notes that it names.

const { DB_MIGRATIONS } = env as unknown as { DB_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
const NUI = "eval-nui";
const MAX_USD = 3;
// A plan with a date and a weekly habit, which the questions of eval:memory do not need.
const PLANS: Episode[] = [
  ["2", "あさって、バドミントンの練習試合があるんだ", "しあい、/おーえん/してるね。"],
  ["1", "バドミントンは、毎週水曜に習いに行ってるよ", "すいよーび、/たのしみだね。"],
];
const TALKS = [...EPISODES, ...PLANS];
// Every so many episodes, the voice was not known.
const UNKNOWN_EVERY = 10;
// How many lines one request checks.
const CHECKED_AT_ONCE = 20;

const JUDGE =
  "Wikiの行と、その行が出典にしている記録を渡します。行に書いてあることが、記録から言えるかを、1行ずつ確かめてください。" +
  "言いかえや、会話の日付から計算した日付、出典のページの題名へのリンクはかまいません。記録にないことを足していたり、だれのことかを取りちがえていたり、いまも続いているかを取りちがえていたりすれば、okをfalseにして、whyに何がちがうかを短く書きます。問題がなければ、whyは空文字にします。";

async function remember(): Promise<void> {
  const personId = (await new People(env.DB).add("ひなた"))!;
  const now = Date.now();
  await writeEpisodes(
    env.DB,
    TALKS.map((episode, i) => ({
      id: crypto.randomUUID(),
      events: eventsOf(episode, NUI, now).map((event) => (i % UNKNOWN_EVERY === UNKNOWN_EVERY - 1 ? event : { ...event, voiceScores: [{ personId, score: 0.9 }] })),
    })),
  );
  await env.DB.batch(
    NOTES.flatMap(({ name, state, notes }, i) => [
      env.DB
        .prepare("INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at, ended_at) VALUES (?, ?, 'create', ?, ?, '', ?, ?)")
        .bind(`job-${i}`, NUI, state, name, now, now + i),
      env.DB.prepare("INSERT INTO skill_coding_job_files (skill_coding_job_id, path, content, updated_at) VALUES (?, 'notes.md', ?, ?)").bind(`job-${i}`, notes, now),
    ]),
  );
}

type Line = { page: string; text: string; sources: string };

// The lines of the pages, each with the records that it names.
async function linesOf(pages: WikiEval["pages"]): Promise<Line[]> {
  const { results: talks } = await env.DB.prepare(
    `SELECT '会話' || w.number AS name, date(e.started_at / 1000, 'unixepoch', '+9 hours') || char(10) ||
       (SELECT group_concat(CASE WHEN u.speaker = 'nui' THEN 'ぬい' ELSE COALESCE(p.name, 'だれかはわからない') END || ': ' || u.text, char(10))
        FROM utterances AS u LEFT JOIN speaker_identification_people AS p ON p.id = u.person_id WHERE u.episode_id = e.id) AS text
     FROM wiki_episodes AS w JOIN episodes AS e ON e.id = w.episode_id`,
  ).all<{ name: string; text: string }>();
  const { results: jobs } = await env.DB.prepare(
    `SELECT 'わざづくり' || w.number AS name, 'わざ: ' || j.name || char(10) || f.content AS text
     FROM wiki_coding_jobs AS w JOIN skill_coding_jobs AS j ON j.id = w.skill_coding_job_id
     JOIN skill_coding_job_files AS f ON f.skill_coding_job_id = j.id`,
  ).all<{ name: string; text: string }>();
  const records = new Map([...talks, ...jobs].map(({ name, text }) => [name, text]));
  const allNotes = jobs.map(({ text }) => text).join("\n\n");
  return pages.flatMap(({ title, body }) =>
    body
      .split("\n")
      .filter((text) => text.trim() !== "" && !text.startsWith("#"))
      .map((text) => {
        const named = [...text.matchAll(/\[((?:会話|わざづくり)\d+)\]/g)].map(([, name]) => `【${name}】\n${records.get(name) ?? "（ない）"}`);
        return { page: title, text, sources: text.includes("https://") ? [...named, allNotes].join("\n\n") : named.join("\n\n") };
      }),
  );
}

async function check(lines: Line[], usage: Usage): Promise<WikiEval["wrong"]> {
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  const model = env.SKILL_REVIEW_MODEL;
  const Checked = z.object({ lines: z.array(z.object({ n: z.int(), ok: z.boolean(), why: z.string() })) });
  const parts = Array.from({ length: Math.ceil(lines.length / CHECKED_AT_ONCE) }, (_, i) => lines.slice(i * CHECKED_AT_ONCE, (i + 1) * CHECKED_AT_ONCE));
  const wrong = await Promise.all(
    parts.map(async (part) => {
      const response = await client.responses.parse({
        model,
        instructions: JUDGE,
        input: part.map(({ page, text, sources }, n) => `# 行${n}（ページ「${page}」）\n${text}\n\n## 出典\n${sources}`).join("\n\n---\n\n"),
        text: { format: zodTextFormat(Checked, "checked") },
        reasoning: { effort: "low" },
      });
      usage.tokens(model, response.usage);
      const checked = response.output_parsed?.lines ?? [];
      return part.flatMap(({ page, text }, n) => {
        const found = checked.find((line) => line.n === n);
        return found?.ok ? [] : [{ page, line: text, why: found?.why ?? "確かめられなかった" }];
      });
    }),
  );
  return wrong.flat();
}

it("writes the Wiki", { timeout: 30 * 60_000 }, async ({ task }) => {
  await applyD1Migrations(env.DB, DB_MIGRATIONS);
  await remember();
  const deps = wikiDeps(env);
  let turns = 0;
  const started = Date.now();
  const result = await writeWiki(NUI, MAX_USD, {
    ...deps,
    model: (options) => {
      const model = deps.model(options);
      return { turn: (...args) => (turns++, model.turn(...args)) };
    },
  });
  const ms = Date.now() - started;
  const { results: pages } = await env.DB.prepare(
    `SELECT p.directory, p.title, p.summary, v.body, (SELECT group_concat(name, '、') FROM wiki_page_names WHERE page_id = p.id) AS names
     FROM wiki_pages AS p JOIN wiki_page_versions AS v ON v.page_id = p.id
     WHERE v.number = (SELECT MAX(number) FROM wiki_page_versions WHERE page_id = p.id) ORDER BY p.directory, p.title`,
  ).all<WikiEval["pages"][number]>();
  const { results: unused } = await env.DB.prepare(
    `SELECT u.text FROM wiki_episodes AS w JOIN utterances AS u ON u.episode_id = w.episode_id AND u.seq = 1
     WHERE NOT EXISTS (SELECT 1 FROM wiki_page_episodes AS l JOIN wiki_pages AS p ON p.id = l.page_id WHERE l.episode_number = w.number AND p.kind <> 'schedule')`,
  ).all<{ text: string }>();
  const usage = new Usage();
  const lines = await linesOf(pages);
  const wrong = await check(lines, usage);
  const evaluated: WikiEval = {
    pages,
    lines: lines.length,
    wrong,
    onlyInSchedule: unused.map(({ text }) => text),
    turns,
    ms,
    usd: result.usd,
    checkUsd: usage.toJSON().reduce((sum, used) => sum + (costOf(used) ?? 0), 0),
  };
  (task.meta as { result?: WikiEval }).result = evaluated;
  expect(result.more).toBe(false);
});
