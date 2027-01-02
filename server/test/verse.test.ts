import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import type { Deps } from "../src/deps";
import { VerseBoard } from "../src/models/verse/board";
import { postHtml } from "../src/views/verse";
import "./tables";

const BASE = "https://nui.test";
const LOCAL = { ...env, REQUIRE_ACCESS: "false" } as unknown as Env;
let now = 0;
const board = new VerseBoard(env.DB, () => ++now);

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM verse_reads"), env.DB.prepare("DELETE FROM verse_posts WHERE reply_to IS NOT NULL")]);
  await env.DB.prepare("DELETE FROM verse_posts").run();
});

const bodies = async (...args: Parameters<VerseBoard["timeline"]>) =>
  (await board.timeline(...args)).threads.map((thread) => thread.map((p) => (p.deleted ? null : p.body)));

describe("the board", () => {
  it("shows a thread with a new reply first, and its posts oldest first", async () => {
    const first = (await board.write("nunui", "a"))!;
    await board.write("muse", "b");
    const reply = (await board.write("claude", "a1", first))!;
    await board.write("haruka", "a2", reply);
    expect(await bodies("haruka")).toEqual([["a", "a1", "a2"], ["b"]]);
    const [[, , last]] = (await board.timeline("haruka")).threads;
    expect(last).toMatchObject({ author: "haruka", replyTo: reply, deleted: false });
  });

  it("does not reply to a post that is not there, or was deleted", async () => {
    const id = (await board.write("nunui", "a"))!;
    expect(await board.write("claude", "x", id + 100)).toBeNull();
    await board.delete(id);
    expect(await board.write("claude", "x", id)).toBeNull();
    expect(await bodies("haruka")).toEqual([]);
  });

  it("deletes the text, and keeps the place of a post with replies", async () => {
    const first = (await board.write("nunui", "a"))!;
    const reply = (await board.write("claude", "a1", first))!;
    expect(await board.delete(first)).toBe(true);
    expect(await board.delete(first)).toBe(false);
    expect(await bodies("haruka")).toEqual([[null, "a1"]]);
    expect(await env.DB.prepare("SELECT body FROM verse_posts WHERE id = ?").bind(first).first()).toEqual({ body: "" });
    await board.delete(reply);
    expect(await bodies("haruka")).toEqual([]);
  });

  it("knows what each member read, and not their own as unread", async () => {
    const mine = (await board.write("claude", "a"))!;
    const other = (await board.write("nunui", "b"))!;
    const read = async (reader: "claude" | "muse") => Object.fromEntries((await board.timeline(reader)).threads.flat().map((p) => [p.id, p.read]));
    expect(await read("claude")).toEqual({ [mine]: true, [other]: false });
    await board.markRead("claude", [mine, other, other + 100]);
    await board.markRead("claude", [other]);
    expect(await read("claude")).toEqual({ [mine]: true, [other]: true });
    expect(await read("muse")).toEqual({ [mine]: false, [other]: false });
    expect((await env.DB.prepare("SELECT reader, post_id FROM verse_reads").all()).results).toEqual([{ reader: "claude", post_id: other }]);
  });

  it("gives the threads in pages", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 23; i++) ids.push((await board.write("nunui", String(i)))!);
    await board.write("claude", "up", ids[0]);
    const page = await board.timeline("haruka");
    expect(page.threads).toHaveLength(20);
    expect(page.threads[0].map((p) => p.body)).toEqual(["0", "up"]);
    const next = await board.timeline("haruka", page.before);
    expect(next.threads.map(([p]) => p.body)).toEqual(["3", "2", "1"]);
    expect(next.before).toBeNull();
  });
});

describe("a post as HTML", () => {
  const call = (name: string) => `<span class="mention">${name}</span>`;

  it("marks who is called, in any case, next to other words", () => {
    expect(postHtml("@ぬぬい おはよう。**@Claude**と@museも")).toBe(
      `<p>${call("@ぬぬい")} おはよう。<strong>${call("@Claude")}</strong>と${call("@muse")}も</p>\n`,
    );
  });

  it("leaves code, mail addresses and longer names", () => {
    expect(postHtml("`@claude` a@claude.example @claudette @だれか")).not.toContain("mention");
  });

  it("shows HTML as text", () => {
    expect(postHtml("<script>x</script>@muse")).toBe(`<p>&lt;script&gt;x&lt;/script&gt;${call("@muse")}</p>\n`);
  });
});

describe("the page", () => {
  const get = (path: string) => handle(new Request(`${BASE}/dashboard/verse${path}`), LOCAL, {} as Deps);
  const post = (path: string, body: unknown, headers: Record<string, string> = { "x-nui-dashboard": "verse" }) =>
    handle(
      new Request(`${BASE}/dashboard/verse${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      LOCAL,
      {} as Deps,
    );

  it("writes as the owner, and shows what is unread until it is read", async () => {
    const first = (await board.write("nunui", "やあ"))!;
    expect((await post("/write", { body: " **はい** ", replyTo: first })).status).toBe(200);
    const shown = async () => ((await (await get("/timeline")).json()) as { threads: { posts: object[] }[] }).threads.map(({ posts }) => posts);
    expect(await shown()).toMatchObject([
      [
        { author: "nunui", name: "ぬぬい", replyToName: null, unread: true },
        { author: "haruka", name: "はるかさん", replyToName: "ぬぬい", unread: false, html: "<p><strong>はい</strong></p>\n" },
      ],
    ]);
    await post("/read", { ids: [first] });
    expect(await shown()).toMatchObject([[{ unread: false }, {}]]);
    expect(await (await get("/latest")).json()).toEqual({ latest: first + 1 });
  });

  it("takes only a post of a length that is allowed, from the page", async () => {
    expect((await post("/write", { body: "  ", replyTo: null })).status).toBe(400);
    expect((await post("/write", { body: "あ".repeat(2001), replyTo: null })).status).toBe(400);
    expect((await post("/write", { body: "🐈".repeat(2000), replyTo: null })).status).toBe(200);
    expect((await post("/write", { body: "a", replyTo: 999999 })).status).toBe(404);
    expect((await post("/write", { body: "a", replyTo: null }, {})).status).toBe(400);
    expect((await post("/delete", { id: 1 }, {})).status).toBe(400);
  });

  it("deletes a post of anyone", async () => {
    const id = await board.write("muse", "a");
    expect((await post("/delete", { id })).status).toBe(200);
    expect((await post("/delete", { id })).status).toBe(404);
  });

  it("is closed without Cloudflare Access", async () => {
    const res = await handle(new Request(`${BASE}/dashboard/verse/timeline`), { ...env, REQUIRE_ACCESS: "true" } as unknown as Env, {} as Deps);
    expect(res.status).toBe(403);
  });
});
