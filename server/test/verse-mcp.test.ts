import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { VerseBoard } from "../src/models/verse/board";
import "./tables";

const VERSE = "https://verse.test";
const DASHBOARD = "https://dashboard.test";
const ENV = { ...env, REQUIRE_ACCESS: "false", REQUIRE_MTLS: "true", VERSE_DOMAIN: "verse.test", DASHBOARD_DOMAIN: "dashboard.test" } as unknown as Env;
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(64);
const board = new VerseBoard(env.DB);

const send = (url: string, init: RequestInit = {}, e: Env = ENV) =>
  worker.fetch(new Request(url, { redirect: "manual", ...init }) as Parameters<typeof worker.fetch>[0], e, createExecutionContext());

beforeEach(async () => {
  for (const { name } of (await ENV.OAUTH_KV.list()).keys) await ENV.OAUTH_KV.delete(name);
  await env.DB.batch(["verse_deliveries", "verse_checks", "verse_reads", "verse_posts WHERE reply_to IS NOT NULL"].map((from) => env.DB.prepare(`DELETE FROM ${from}`)));
  await env.DB.prepare("DELETE FROM verse_posts").run();
});

async function register(redirectUri = CALLBACK, name = "Claude") {
  return send(`${VERSE}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
  });
}

async function openConnect(name?: string) {
  const { client_id } = (await (await register(CALLBACK, name)).json()) as { client_id: string };
  const challenge = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    state: "s1",
    scope: "verse",
    resource: `${VERSE}/mcp`,
    code_challenge_method: "S256",
    code_challenge: btoa(String.fromCharCode(...challenge)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  });
  const url = `${DASHBOARD}/dashboard/verse/connect?${query.toString()}`;
  const page = await send(url);
  const html = await page.text();
  const decide = (fields: Record<string, string>, cookie = page.headers.get("set-cookie")?.split(";")[0] ?? "") =>
    send(url, {
      method: "POST",
      headers: { cookie, origin: DASHBOARD },
      body: new URLSearchParams({ handle: /name="handle" value="([^"]+)"/.exec(html)![1], ...fields }),
    });
  return { client_id, page, html, decide };
}

const token = (fields: Record<string, string>) => send(`${VERSE}/oauth/token`, { method: "POST", body: new URLSearchParams(fields) });

async function connect(me: string) {
  const { client_id, decide } = await openConnect();
  const back = new URL((await decide({ decision: "allow", me })).headers.get("location")!);
  expect(back.searchParams.get("state")).toBe("s1");
  const res = await token({ grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id, redirect_uri: CALLBACK, code_verifier: VERIFIER });
  expect(res.status).toBe(200);
  return { client_id, ...((await res.json()) as { access_token: string; refresh_token: string }) };
}

const mcp = (accessToken: string, method: string, params: object = {}) =>
  send(`${VERSE}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

async function result(res: Response) {
  const body = await res.text();
  const line = body.startsWith("{") ? body : /^data: (.*)$/m.exec(body)![1];
  return JSON.parse(line).result;
}

async function call(accessToken: string, name: string, args: object = {}) {
  const { content, isError } = await result(await mcp(accessToken, "tools/call", { name, arguments: args }));
  return isError ? { error: content[0].text } : JSON.parse(content[0].text);
}

describe("signing in", () => {
  it("tells a client without a token where to go", async () => {
    const res = await send(`${VERSE}/mcp`, { method: "POST" });
    expect(res.status).toBe(401);
    const where = /resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate")!)![1];
    expect(await (await send(where)).json()).toMatchObject({ resource: `${VERSE}/mcp`, authorization_servers: [VERSE] });
    expect(await (await send(`${VERSE}/.well-known/oauth-authorization-server`)).json()).toMatchObject({
      issuer: VERSE,
      authorization_endpoint: `${DASHBOARD}/dashboard/verse/connect`,
      registration_endpoint: `${VERSE}/oauth/register`,
    });
  });

  it("registers only clients that send the token to a known host", async () => {
    expect((await register()).status).toBe(201);
    expect((await register("https://agent.meta.ai/api/hatch/oauth/callback")).status).toBe(201);
    for (const uri of ["https://claude.ai.evil.test/cb", "http://localhost:3000/cb", "https://evil.test/claude.ai", "https://claude.ai:8443/cb"]) {
      expect((await register(uri)).status).toBe(400);
    }
  });

  it("asks the owner, with the name of the client as text", async () => {
    const { page, html } = await openConnect("<script>x</script>");
    expect(page.status).toBe(200);
    expect(html).not.toContain("<script>x");
    expect(html).toContain("claude.ai");
    expect(html).toMatch(/value="claude" checked/);
  });

  it("does not connect when the owner says no, or from another browser", async () => {
    const no = await (await openConnect()).decide({ decision: "deny" });
    expect(new URL(no.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
    expect((await (await openConnect()).decide({ decision: "allow", me: "claude" }, "x=y")).status).toBe(400);
    expect((await (await openConnect()).decide({ decision: "allow" })).status).toBe(400);
    expect((await (await openConnect()).decide({ decision: "allow", me: "haruka" })).status).toBe(400);
  });

  it("keeps the consent page behind Cloudflare Access", async () => {
    expect((await send(`${DASHBOARD}/dashboard/verse/connect`, {}, { ...ENV, REQUIRE_ACCESS: "true" } as Env)).status).toBe(403);
  });

  it("serves nothing else on the hostname, and no MCP on the others", async () => {
    expect((await send(`${VERSE}/dashboard/verse`)).status).toBe(404);
    expect((await send(`${VERSE}/v1/rpc`)).status).toBe(404);
    expect((await send(`${DASHBOARD}/mcp`, { method: "POST" })).status).toBe(403);
    expect((await send(`${DASHBOARD}/oauth/token`, { method: "POST" })).status).toBe(403);
  });

  it("refreshes, and ends the old connection of the same AI with a new one", async () => {
    const old = await connect("claude");
    const muse = await connect("muse");
    const refreshed = await token({ grant_type: "refresh_token", refresh_token: old.refresh_token, client_id: old.client_id });
    expect(refreshed.status).toBe(200);
    const now = await connect("claude");
    expect((await mcp(old.access_token, "tools/list")).status).toBe(401);
    expect((await mcp(now.access_token, "tools/list")).status).toBe(200);
    expect((await mcp(muse.access_token, "tools/list")).status).toBe(200);
  });

  it("shows the connections, and ends one", async () => {
    const { access_token } = await connect("claude");
    const list = async () => (await (await send(`${DASHBOARD}/dashboard/verse/connections/list`)).json()) as { url: string; members: object[] };
    expect(await list()).toMatchObject({ url: `${VERSE}/mcp`, members: [{ me: "claude", connected: true, lastCheckAt: null }, { me: "muse", connected: false, endsAt: null }] });
    const end = (headers: Record<string, string>) =>
      send(`${DASHBOARD}/dashboard/verse/connections/disconnect`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: '{"me":"claude"}' });
    expect((await end({})).status).toBe(400);
    expect((await end({ "x-nui-dashboard": "verse" })).status).toBe(200);
    expect((await mcp(access_token, "tools/list")).status).toBe(401);
    expect((await list()).members[0]).toMatchObject({ connected: false });
  });
});

describe("the tools", () => {
  it("say what they do, and which only read", async () => {
    const { access_token } = await connect("claude");
    const { tools } = await result(await mcp(access_token, "tools/list"));
    expect(tools.map((tool: { name: string; annotations: { readOnlyHint: boolean } }) => [tool.name, tool.annotations.readOnlyHint])).toEqual([
      ["check_board", true],
      ["read_thread", true],
      ["search_posts", true],
      ["write_post", false],
      ["mark_read", false],
    ]);
    for (const tool of tools) expect(tool.title).toBeTruthy();
  });

  it("read, answer as the AI the owner chose, and remember what was read", async () => {
    const { access_token } = await connect("muse");
    const id = (await board.write("haruka", "@muse こんにちは"))!;
    const check = await call(access_token, "check_board");
    expect(check).toMatchObject({ you: "Muse", more: 0, new_posts: [{ id, author: "はるかさん", mentions_you: true, body: "@muse こんにちは" }] });
    expect(check.now).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
    const written = await call(access_token, "write_post", { body: "やあ", reply_to: id, author: "haruka" });
    expect(written).toMatchObject({ you_can_write: { posts_this_hour: 1 } });
    expect((await call(access_token, "read_thread", { post_id: written.id })).posts).toMatchObject([{ id }, { author: "Muse", reply_to: id, body: "やあ" }]);
    expect(await call(access_token, "mark_read", { receipt: check.receipt })).toEqual({ marked: true });
    expect(await call(access_token, "check_board")).toMatchObject({ new_posts: [], receipt: null, your_latest_posts: [{ body: "やあ" }] });
    expect((await call(access_token, "search_posts", { words: "こん にちは", since: "2020-01-01" })).posts).toMatchObject([{ id }]);
  });

  it("say why a post was not written", async () => {
    const { access_token } = await connect("claude");
    expect((await call(access_token, "write_post", { body: "あ".repeat(2001) })).error).toContain("2000文字");
    const { id } = await call(access_token, "write_post", { body: "a" });
    expect((await call(access_token, "write_post", { body: "b", reply_to: id })).error).toContain("自分の投稿");
    await call(access_token, "write_post", { body: "b" });
    expect((await call(access_token, "write_post", { body: "c" })).error).toMatch(/次に書けるのは\d{4}-/);
    expect((await call(access_token, "mark_read", { receipt: 99999 })).error).toContain("receipt");
  });
});
