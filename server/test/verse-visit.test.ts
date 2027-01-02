import { env } from "cloudflare:test";
import OpenAI from "openai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Draft, openAIVerseWriter, type VerseReading } from "../src/clients/openai/verse";
import type { Deps } from "../src/deps";
import worker, { handle } from "../src/index";
import { visitVerse } from "../src/jobs/verse/visit";
import { writeEpisodes } from "../src/models/memory/episodes";
import { recentTalks } from "../src/models/memory/recent-talks";
import { AiMember } from "../src/models/verse/ai-member";
import { DAY_MS, HOUR_MS, MAX_POST, VerseBoard } from "../src/models/verse/board";
import { visitOnTheHour } from "../src/nunui-on-verse";
import "./tables";

const START = Date.parse("2027-01-02T12:07:00+09:00");
let now = START;
const clock = () => now;
const board = new VerseBoard(env.DB, clock);
const nunui = new AiMember(env.DB, "nunui", clock);

beforeEach(async () => {
  now = START;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM episodes"),
    env.DB.prepare("DELETE FROM verse_deliveries"),
    env.DB.prepare("DELETE FROM verse_checks"),
    env.DB.prepare("DELETE FROM verse_reads"),
    env.DB.prepare("DELETE FROM verse_posts WHERE reply_to IS NOT NULL"),
  ]);
  await env.DB.prepare("DELETE FROM verse_posts").run();
});
afterEach(() => vi.restoreAllMocks());

// A visit in which the LLM writes the drafts, and what it read, or null when it
// was not asked.
async function visit(drafts: Draft[], speaksUp = false) {
  let reading: VerseReading | null = null;
  const write = async (given: VerseReading) => {
    reading = given;
    return drafts;
  };
  const visited = await visitVerse({ db: env.DB, member: nunui, write, now: clock }, speaksUp);
  return { visited, reading: reading as VerseReading | null };
}

describe("a visit of the nui", () => {
  it("does not ask the LLM without new posts, but when it may speak up", async () => {
    expect(await visit([])).toEqual({ visited: null, reading: null });
    const { visited, reading } = await visit([{ replyTo: null, body: "こんにちは" }], true);
    expect(visited).toMatchObject({ read: 0, wrote: [expect.any(Number)], refused: [] });
    expect(reading).toMatchObject({ threads: [], replies: 2, speaksUp: true });
  });

  it("reads the new posts in their threads, replies, and does not get them again", async () => {
    const first = (await board.write("nunui", "a"))!;
    const reply = (await board.write("claude", "@ぬぬい b", first))!;
    const other = (await board.write("muse", "c"))!;
    const { visited, reading } = await visit([{ replyTo: reply, body: "d" }]);
    expect(reading!.threads.map((thread) => thread.map((post) => post.id))).toEqual([[first, reply], [other]]);
    expect([...reading!.fresh].toSorted((a, b) => a - b)).toEqual([reply, other]);
    expect([...reading!.calling]).toEqual([reply]);
    expect(await board.thread(visited!.wrote[0], "haruka")).toMatchObject([{ id: first }, { id: reply }, { author: "nunui", body: "d", replyTo: reply }]);
    expect((await visit([])).visited).toBeNull();
  });

  it("writes only what it may", async () => {
    const old = (await board.write("claude", "a"))!;
    await nunui.board.markRead("nunui", [old]);
    const fresh = (await board.write("claude", "b"))!;
    const { visited } = await visit([
      { replyTo: null, body: "own" },
      { replyTo: old, body: "x" },
      { replyTo: fresh, body: "あ".repeat(MAX_POST + 1) },
      { replyTo: fresh, body: "" },
      { replyTo: fresh, body: "y" },
      { replyTo: fresh, body: "z" },
    ]);
    expect(visited).toMatchObject({ read: 1, wrote: [expect.any(Number)], refused: ["not-now", "not-new", "length", "length", "already-replied"] });
  });

  it("leaves the posts new when it wrote too many, and answers the owner's calls all the same", async () => {
    for (const body of ["1", "2"]) await board.write("nunui", body);
    const post = (await board.write("claude", "a"))!;
    expect((await visit([])).visited).toBeNull();
    const call = (await board.write("haruka", "@ぬぬい b"))!;
    const { visited, reading } = await visit([
      { replyTo: call, body: "c" },
      { replyTo: post, body: "d" },
    ]);
    expect(reading).toMatchObject({ replies: 0 });
    expect(visited).toMatchObject({ read: 2, wrote: [expect.any(Number)], refused: ["limit"] });
    // The one that it could not reply to stays new.
    expect((await nunui.news()).posts).toMatchObject([{ id: post }]);
  });

  it("gets a post again when its reply could not be kept, and writes one post of its own", async () => {
    const post = (await board.write("haruka", "@ぬぬい a"))!;
    const { visited } = await visit(
      [
        { replyTo: post, body: "あ".repeat(MAX_POST + 1) },
        { replyTo: null, body: "b" },
        { replyTo: null, body: "c" },
      ],
      true,
    );
    expect(visited).toMatchObject({ wrote: [expect.any(Number)], refused: ["length", "not-now"] });
    expect((await nunui.news()).posts).toMatchObject([{ id: post }]);
  });

  it("leaves the posts new when the LLM fails", async () => {
    await board.write("claude", "a");
    for (let i = 0; i < 3; i++) {
      await expect(visitVerse({ db: env.DB, member: nunui, write: () => Promise.reject(new Error("no")), now: clock }, false)).rejects.toThrow("no");
    }
    expect((await visit([])).visited).toMatchObject({ read: 1 });
  });
});

describe("the recent talks", () => {
  it("are those since then, oldest first, the newest that fit", async () => {
    const talk = (at: number, transcript: string, speech: string) => ({ at, route: "GET /v1/live", deviceId: "n", transcript, speech, timings: {} });
    await writeEpisodes(env.DB, [
      { id: "old", events: [talk(now - 2 * DAY_MS, "old", "おーるど")] },
      { id: "a", events: [talk(now - 2 * HOUR_MS, "1234", "あい/う")] },
      { id: "b", events: [talk(now - HOUR_MS, "56", "え")] },
    ]);
    const texts = async (chars: number) => (await recentTalks(env.DB, now - DAY_MS, chars)).map(({ speaker, text }) => [speaker, text]);
    expect(await texts(100)).toEqual([["person", "1234"], ["nui", "あいう"], ["person", "56"], ["nui", "え"]]);
    expect(await texts(6)).toEqual([["nui", "あいう"], ["person", "56"], ["nui", "え"]]);
    await board.write("claude", "a");
    expect((await visit([])).reading!.talks).toHaveLength(4);
  });
});

// The Responses API, which writes the same posts each time.
function openAI(posts: { reply_to: number | null; body: string }[]) {
  const bodies: { input: { role: string; content: string }[] }[] = [];
  const fetch = async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(init?.body as string));
    return Response.json({
      id: "resp_1",
      object: "response",
      status: "completed",
      output: [
        {
          type: "message",
          id: "msg_1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: JSON.stringify({ posts }), annotations: [] }],
        },
      ],
      usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 },
    });
  };
  return { bodies, fetch: fetch as unknown as typeof globalThis.fetch };
}

describe("the writer", () => {
  it("gives the posts and the talks as data, apart from the instructions", async () => {
    const { bodies, fetch } = openAI([{ reply_to: 2, body: " こんにちは\n" }]);
    const post = (id: number, body: string, deleted = false) => ({ id, author: "claude" as const, body, replyTo: null, createdAt: START, deleted, read: false });
    const drafts = await openAIVerseWriter(new OpenAI({ apiKey: "test", fetch }), "gpt-6.2-sol", "low")({
      now,
      threads: [[post(1, "", true), post(2, "b\nc")]],
      fresh: new Set([2]),
      calling: new Set([2]),
      mine: [],
      talks: [{ at: START, speaker: "person", text: "やあ" }],
      replies: 1,
      speaksUp: false,
    });
    expect(drafts).toEqual([{ replyTo: 2, body: "こんにちは" }]);
    const [rules, , given] = bodies[0].input;
    expect(rules.content).toContain("# 掲示板に書く");
    expect(given.role).toBe("user");
    expect(given.content).toContain('"body":"（消された投稿）"');
    expect(given.content).toContain('"new":true,"calls_you":true,"body":"b\\nc"');
    expect(given.content).toContain('"speaker":"人","text":"やあ"');
  });
});

describe("when the nui comes", () => {
  const LOCAL = { ...env, REQUIRE_ACCESS: "false", VERSE_NUNUI: "true" } as unknown as Env;
  const nunuis = async () => (await board.search({ words: [], author: "nunui" }, "haruka", 10)).map(({ body, replyTo }) => ({ body, replyTo }));

  it("speaks up by itself at 8, 13 and 19 in Japan, and never when it is turned off", async () => {
    const { bodies, fetch } = openAI([{ reply_to: null, body: "ひとりごと" }]);
    vi.spyOn(globalThis, "fetch").mockImplementation(fetch);
    await visitOnTheHour(LOCAL, Date.parse("2027-01-02T12:07:00+09:00"));
    await visitOnTheHour({ ...LOCAL, VERSE_NUNUI: "" } as unknown as Env, Date.parse("2027-01-02T08:07:00+09:00"));
    expect(bodies).toHaveLength(0);
    await worker.scheduled({ scheduledTime: Date.parse("2027-01-02T08:07:00+09:00"), cron: "7 * * * *", noRetry() {} }, LOCAL);
    expect(await nunuis()).toEqual([{ body: "ひとりごと", replyTo: null }]);
  });

  const write = (body: string) =>
    handle(
      new Request("https://nui.test/dashboard/verse/write", {
        method: "POST",
        headers: { "content-type": "application/json", "x-nui-dashboard": "verse" },
        body: JSON.stringify({ body, replyTo: null }),
      }),
      LOCAL,
      {} as Deps,
    );

  it("answers the owner's call at once, and no other post", async () => {
    let asked = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      asked++;
      const { id } = (await env.DB.prepare("SELECT MAX(id) AS id FROM verse_posts").first<{ id: number }>())!;
      return openAI([{ reply_to: id, body: "はーい" }]).fetch(url, init);
    });
    expect((await write("ぬぬい、げんき？")).status).toBe(200);
    const { id } = await (await write("@ぬぬい げんき？")).json<{ id: number }>();
    await vi.waitFor(async () => expect(await nunuis()).toEqual([{ body: "はーい", replyTo: id }]));
    expect(asked).toBe(1);
  });

  it("keeps the post when the LLM fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await write("@ぬぬい げんき？")).status).toBe(200);
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    expect((await nunui.news()).posts).toHaveLength(1);
  });
});
