import { describe, expect, it, vi } from "vitest";
import { checkUrl, fetchPage, MAX_PAGE } from "../src/skills/coding/page";

describe("fetching a page", () => {
  it("refuses what is not a public https page", () => {
    for (const url of [
      "http://example.com",
      "https://user:pw@example.com",
      "https://example.com:8443",
      "https://localhost/x",
      "https://printer.local",
      "https://10.0.0.1",
      "https://192.168.1.10",
      "https://169.254.169.254/latest",
      "https://[::1]/",
      "https://intranet",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expect(() => checkUrl(url), url).toThrow();
    }
    expect(checkUrl("https://example.com/a?b=c").hostname).toBe("example.com");
  });

  const respond = (body: string, headers: Record<string, string>, status = 200) =>
    new Response(body, { status, headers });

  it("returns the text of an HTML page without its markup", async () => {
    const html =
      "<html><head><title>t</title><style>p{}</style></head><body><script>alert(1)</script>" +
      "<svg/><h1>ミラクル&amp;ライト</h1><p>色は&#x8d64;と<b>青</b></p><ul><li>1</li><li>2</li></ul></body></html>";
    const fetcher = vi.fn(async () => respond(html, { "content-type": "text/html; charset=utf-8" }));
    expect(await fetchPage("https://example.com", fetcher as typeof fetch)).toBe("ミラクル&ライト\n色は赤と青\n1\n2");
  });

  it("reads the page in the charset of its Content-Type", async () => {
    // 日本 in Shift_JIS.
    const nihon = new Uint8Array([0x93, 0xfa, 0x96, 0x7b]);
    const page = (type: string, body: Uint8Array) =>
      fetchPage("https://example.com", (async () => new Response(body, { headers: { "content-type": type } })) as typeof fetch);
    expect(await page("text/plain; charset=Shift_JIS", nihon)).toBe("日本");
    const html = new Uint8Array([...new TextEncoder().encode("<p>"), ...nihon, ...new TextEncoder().encode("</p>")]);
    expect(await page('text/html; charset="shift_jis"', html)).toBe("日本");
    expect(await page("text/plain; charset=no-such-charset", new TextEncoder().encode("日本"))).toBe("日本");
  });

  it("returns the text of a page that leaves out the end tag of head", async () => {
    const html = "<html><head><title>t</title><body><p>本文</p></body></html>";
    const fetcher = vi.fn(async () => respond(html, { "content-type": "text/html" }));
    expect(await fetchPage("https://example.com", fetcher as typeof fetch)).toBe("本文");
  });

  it("follows redirects only to public pages", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(respond("", { location: "/next" }, 301))
      .mockResolvedValueOnce(respond("ok", { "content-type": "text/plain" }));
    expect(await fetchPage("https://example.com/a", fetcher)).toBe("ok");
    expect(fetcher.mock.calls[1][0]).toBe("https://example.com/next");

    const toPrivate = vi.fn(async () => respond("", { location: "https://127.0.0.1/admin" }, 302));
    await expect(fetchPage("https://example.com/a", toPrivate)).rejects.toThrow("not on the public internet");
  });

  it("refuses what is not text, and cuts a long page", async () => {
    await expect(fetchPage("https://example.com/a.png", vi.fn(async () => respond("x", { "content-type": "image/png" })))).rejects.toThrow(
      "not text",
    );
    await expect(fetchPage("https://example.com/x", vi.fn(async () => respond("", {}, 404)))).rejects.toThrow("404");
    const long = await fetchPage(
      "https://example.com/long",
      vi.fn(async () => respond("あ".repeat(MAX_PAGE + 10), { "content-type": "text/plain" })),
    );
    expect(long).toBe(`${"あ".repeat(MAX_PAGE)}\n（ここから先は省きました）`);
  });
});
