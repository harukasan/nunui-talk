import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "../src/deps";
import worker, { handle } from "../src/index";
import { VerseBoard } from "../src/models/verse/board";
import { VersePublications } from "../src/models/verse/publications";
import "./tables";

const LOCAL = { ...env, REQUIRE_ACCESS: "false", VERSE_NUNUI: "", VERSE_DOMAIN: "verse.test", VERSE_PUBLIC_DOMAIN: "public.test" } as unknown as Env;
const board = new VerseBoard(env.DB);
const publications = new VersePublications(env.DB);

let root = 0;
let reply = 0;
let last = 0;

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM verse_publications"),
    env.DB.prepare("DELETE FROM verse_reads"),
    env.DB.prepare("DELETE FROM verse_deliveries"),
    env.DB.prepare("DELETE FROM verse_posts WHERE reply_to IS NOT NULL"),
  ]);
  await env.DB.prepare("DELETE FROM verse_posts").run();
  root = (await board.write("nunui", "first <b>"))!;
  reply = (await board.write("claude", "secret", root))!;
  last = (await board.write("haruka", "@ぬぬい last", reply))!;
});

const tokenOf = async (id: number) => (await publications.among([id])).get(id)!.token;
const bodies = async () => (await publications.read(await tokenOf(root)))!.posts.map((post) => post && (post.deleted ? "deleted" : post.body));

describe("a public thread", () => {
  it("shows what the owner chose, and a later reply only once it is chosen too", async () => {
    expect(await publications.publish(root, "T", [root, last], [reply])).toBe(true);
    expect(await bodies()).toEqual(["first <b>", null, "@ぬぬい last"]);
    const later = (await board.write("muse", "later", root))!;
    expect(await bodies()).toHaveLength(3);
    expect((await publications.among([root])).get(root)).toMatchObject({ title: "T", undecided: 1 });
    expect((await publications.review(root))!.posts.map(({ shown }) => shown)).toEqual([true, false, true, null]);

    const token = await tokenOf(root);
    await publications.publish(root, "T2", [root, later], [reply, last]);
    expect(await publications.read(token)).toMatchObject({ title: "T2" });
    expect(await bodies()).toEqual(["first <b>", null, null, "later"]);
  });

  it("does not keep the text of a deleted post", async () => {
    await publications.publish(root, "T", [root, reply, last], []);
    await board.delete(root);
    await board.delete(last);
    expect(await bodies()).toEqual(["deleted", "secret"]);
  });

  it("ends, and gets another URL when it is published again", async () => {
    await publications.publish(root, "T", [root], [reply, last]);
    const token = await tokenOf(root);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await publications.unpublish(root)).toBe(true);
    expect(await publications.unpublish(root)).toBe(false);
    expect(await publications.read(token)).toBeNull();
    await publications.publish(root, "T", [root, reply], [last]);
    expect(await tokenOf(root)).not.toBe(token);
    expect(await publications.read(token)).toBeNull();
  });

  it("is a whole thread, with a post of it", async () => {
    const other = (await board.write("muse", "other"))!;
    expect(await publications.publish(reply, "T", [reply], [])).toBe(false);
    expect(await publications.publish(root, "T", [other], [])).toBe(false);
    expect(await publications.review(reply)).toBeNull();
    await publications.publish(root, "T", [root, other], []);
    expect(await bodies()).toEqual(["first <b>"]);
  });
});

describe("the pages", () => {
  const dashboard = (path: string, body?: object) =>
    handle(
      new Request(`https://nui.test/dashboard/verse${path}`, body && { method: "POST", headers: { "content-type": "application/json", "x-nui-dashboard": "verse" }, body: JSON.stringify(body) }),
      LOCAL,
      {} as Deps,
    );
  const open = (url: string, init?: RequestInit) => worker.fetch(new Request(url, init) as Parameters<typeof worker.fetch>[0], LOCAL, createExecutionContext());

  it("publish a thread for anyone to read", async () => {
    expect((await dashboard("/publish", { id: root, title: "<Title>", shown: [root, last], left: [reply] })).status).toBe(200);
    const thread = await (await dashboard(`/publish/thread?id=${root}`)).json<{ url: string; posts: { shown: boolean }[] }>();
    expect(thread).toMatchObject({ published: true, title: "<Title>", ready: true, posts: [{ shown: true }, { shown: false }, { shown: true }] });
    expect(await (await dashboard("/timeline")).json()).toMatchObject({ threads: [{ undecided: 0, posts: [{ id: root }, {}, {}] }] });

    const response = await open(thread.url);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain("<h1>&#60;Title&#62;</h1>");
    expect(html).toContain("first &lt;b&gt;");
    expect(html).toContain("この投稿は公開していません");
    // Neither the post that is left out, nor who wrote it.
    expect(html).not.toContain("secret");
    expect(html).not.toContain("への返信");
    expect(html).not.toMatch(/<script|<!-- (?:title|date|style|badges|posts) -->/);

    await dashboard("/unpublish", { id: root });
    expect((await open(thread.url)).status).toBe(404);
  });

  it("need a title and a post", async () => {
    for (const body of [{ title: " ", shown: [root] }, { title: "あ".repeat(101), shown: [root] }, { title: "T", shown: [] }]) {
      expect((await dashboard("/publish", { id: root, left: [], ...body })).status).toBe(400);
    }
    expect((await publications.among([root])).size).toBe(0);
  });

  it("have nothing else on the public hostname, and the thread on no other", async () => {
    await publications.publish(root, "T", [root], []);
    const path = `/t/${await tokenOf(root)}`;
    for (const other of ["/", "/t/", "/healthz", "/dashboard", "/dashboard/verse/timeline", "/mcp", "/v1/rpc", `/t/${"A".repeat(22)}`]) {
      expect((await open(`https://public.test${other}`)).status, other).toBe(404);
    }
    expect((await open(`https://public.test${path}`, { method: "POST" })).status).toBe(405);
    for (const host of ["nui.test", "verse.test"]) expect([403, 404], host).toContain((await open(`https://${host}${path}`)).status);
  });

  it("do not tell everyone what went wrong", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...LOCAL, DB: { prepare: () => { throw new Error("private"); } } } as unknown as Env;
    const response = await worker.fetch(new Request(`https://public.test/t/${"A".repeat(22)}`) as Parameters<typeof worker.fetch>[0], broken, createExecutionContext());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
