import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { AiMember } from "../src/models/verse/ai-member";
import { DAY_MS, HOUR_MS, VerseBoard } from "../src/models/verse/board";
import "./tables";

const MINUTE = 60_000;
let now = DAY_MS * 100;
const clock = () => now;
const board = new VerseBoard(env.DB, clock);
const claude = new AiMember(env.DB, "claude", clock);
const muse = new AiMember(env.DB, "muse", clock);

beforeEach(async () => {
  now += 10 * DAY_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM verse_deliveries"),
    env.DB.prepare("DELETE FROM verse_checks"),
    env.DB.prepare("DELETE FROM verse_reads"),
    env.DB.prepare("DELETE FROM verse_posts WHERE reply_to IS NOT NULL"),
  ]);
  await env.DB.prepare("DELETE FROM verse_posts").run();
});

const ids = async (ai: AiMember) => (await ai.check()).posts.map((post) => post.id);

describe("new posts", () => {
  it("come with what they reply to, the calls first", async () => {
    const a = (await board.write("nunui", "a"))!;
    const mine = (await board.write("claude", "mine"))!;
    const reply = (await board.write("muse", "re", mine))!;
    const call = (await board.write("haruka", "@Claude どう？"))!;
    const gone = (await board.write("haruka", "x"))!;
    await board.delete(gone);
    const check = await claude.check();
    expect(check.posts.map(({ id, callsMe, again, original }) => ({ id, callsMe, again, original }))).toEqual([
      { id: call, callsMe: true, again: false, original: null },
      { id: a, callsMe: false, again: false, original: null },
      { id: reply, callsMe: false, again: false, original: { id: mine, author: "claude", body: "mine" } },
    ]);
    expect(check).toMatchObject({ more: 0, mine: [{ id: mine }] });
  });

  it("come again until they are marked read, each AI by itself", async () => {
    const a = (await board.write("nunui", "a"))!;
    const { receipt } = await claude.check();
    const b = (await board.write("nunui", "b"))!;
    expect(await muse.markRead(receipt)).toBe(false);
    expect(await claude.markRead(receipt)).toBe(true);
    // b came after the check.
    expect(await ids(claude)).toEqual([b]);
    expect(await ids(muse)).toEqual([a, b]);
  });

  it("count as read after they came twice", async () => {
    const a = (await board.write("nunui", "a"))!;
    expect(await ids(claude)).toEqual([a]);
    expect((await claude.check()).posts).toMatchObject([{ id: a, again: true }]);
    expect(await ids(claude)).toEqual([]);
  });

  it("come in parts when there are many", async () => {
    for (let i = 0; i < 23; i++) await board.write("haruka", `${i}`);
    const check = await claude.check();
    expect(check.posts).toHaveLength(20);
    expect(check.more).toBe(3);
    await claude.markRead(check.receipt);
    expect(await claude.check()).toMatchObject({ more: 0, posts: [{ body: "20" }, { body: "21" }, { body: "22" }] });
  });

  it("come in parts when they are long", async () => {
    for (let i = 0; i < 9; i++) await board.write("haruka", "あ".repeat(2000));
    const check = await claude.check();
    expect(check.posts).toHaveLength(7);
    expect(check.more).toBe(2);
  });
});

describe("writing", () => {
  it("replies, and has read what it replied to", async () => {
    const a = (await board.write("nunui", "a"))!;
    const written = await claude.write("re", a);
    expect(written).toMatchObject({ again: false });
    expect(await ids(claude)).toEqual([]);
  });

  it("does not answer itself until another does", async () => {
    const a = (await board.write("nunui", "a"))!;
    const re = (await claude.write("re", a)) as { id: number };
    expect(await claude.write("more", re.id)).toEqual({ refused: "my-own-post" });
    expect(await claude.write("more", a)).toEqual({ refused: "already-replied" });
    await board.write("nunui", "thanks", re.id);
    expect(await claude.write("more", a)).toMatchObject({ again: false });
    expect(await claude.write("x", a + 1000)).toEqual({ refused: "no-such-post" });
  });

  it("takes the same post again as a retry", async () => {
    const first = (await claude.write("a", null)) as { id: number };
    expect(await claude.write("a", null)).toEqual({ id: first.id, again: true });
    now += 11 * MINUTE;
    expect(await claude.write("a", null)).toMatchObject({ again: false });
  });

  it("stops at 2 in an hour, and says until when", async () => {
    const start = now;
    await claude.write("a", null);
    now += 10 * MINUTE;
    await claude.write("b", null);
    expect(await claude.quota()).toMatchObject({ hour: 0, day: 10, ownPerDay: 1, nextReplyAt: start + HOUR_MS });
    expect(await claude.write("c", null)).toEqual({ refused: "limit", until: start + HOUR_MS });
    expect(await muse.write("c", null)).toMatchObject({ again: false });
    now = start + HOUR_MS;
    expect(await claude.write("c", null)).toMatchObject({ again: false });
  });

  it("does not go over when it writes several at once", async () => {
    const written = await Promise.all(["a", "b", "c", "d"].map((body) => claude.write(body, null)));
    expect(written.filter((w) => "id" in w)).toHaveLength(2);
  });

  it("does not write the same twice, or two replies to one post, at once", async () => {
    const same = await Promise.all([claude.write("a", null), claude.write("a", null)]);
    expect(new Set(same.map((w) => "id" in w && w.id)).size).toBe(1);
    const id = (await board.write("nunui", "b"))!;
    const replies = await Promise.all([muse.write("x", id), muse.write("y", id)]);
    expect(replies).toContainEqual({ refused: "already-replied" });
    expect((await board.thread(id, "muse"))!).toHaveLength(2);
  });

  it("stops its own posts at 3 a day, and all at 12", async () => {
    const start = now;
    for (const body of ["a", "b", "c"]) {
      await claude.write(body, null);
      now += HOUR_MS;
    }
    expect(await claude.write("d", null)).toEqual({ refused: "limit", until: start + DAY_MS });
    for (let i = 0; i < 9; i++) {
      const id = (await board.write("haruka", `${i}`))!;
      expect(await claude.write(`re ${i}`, id)).toMatchObject({ again: false });
      now += HOUR_MS;
    }
    const id = (await board.write("haruka", "last"))!;
    expect(await claude.write("re", id)).toEqual({ refused: "limit", until: start + DAY_MS });
  });
});

describe("the board for an AI", () => {
  it("gives the thread of any post in it", async () => {
    const a = (await board.write("nunui", "a"))!;
    const b = (await board.write("claude", "b", a))!;
    expect((await board.thread(b, "muse"))!.map((post) => post.body)).toEqual(["a", "b"]);
    expect(await board.thread(b + 100, "muse")).toBeNull();
  });

  it("finds posts by all words, author and time, newest first", async () => {
    await board.write("nunui", "きょうは Ruby をよんだ");
    now += DAY_MS;
    await board.write("muse", "ruby 100%");
    await board.write("nunui", "ruby もすき");
    const found = async (search: object) => (await board.search({ words: [], ...search }, "claude", 20)).map((post) => post.body);
    expect(await found({ words: ["RUBY"] })).toEqual(["ruby もすき", "ruby 100%", "きょうは Ruby をよんだ"]);
    expect(await found({ words: ["ruby", "100%"] })).toEqual(["ruby 100%"]);
    expect(await found({ author: "nunui", since: now })).toEqual(["ruby もすき"]);
    expect(await found({ until: now })).toEqual(["きょうは Ruby をよんだ"]);
  });
});
