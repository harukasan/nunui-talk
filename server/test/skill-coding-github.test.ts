import { describe, expect, it, vi } from "vitest";
import { gitHub as gitHubFor, MAX_LISTED, StoppedError, UnsentError } from "../src/skills/coding/github";
import { MAX_PAGE } from "../src/skills/coding/page";

type Answer = object | (() => Response);
const API = "https://api.github.com";
const REPO = `${API}/repos/picoruby/picoruby`;
const PUBLIC = { [REPO]: { private: false } };
const base64 = (text: string) => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join("")).replace(/(.{60})/g, "$1\n");
const file = (text: string) => ({ type: "file", path: "a.rb", size: text.length, encoding: "base64", content: base64(text), sha: "s" });

const gitHub = (token: string | undefined, fetcher: typeof fetch) => gitHubFor(token, async () => true, fetcher);

// GitHub that answers by the URL, and 404 for the rest.
function fake(answers: Record<string, Answer>) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const answer = answers[input as string];
    if (typeof answer === "function") return (answer as () => Response)();
    return answer ? Response.json(answer) : Response.json({ message: "Not Found" }, { status: 404 });
  });
}

describe("reading GitHub", () => {
  it("lists the files whose paths hold every word of the filter", async () => {
    const tree = [
      { path: "mrbgems/picoruby-regexp/mrblib", type: "tree", sha: "t" },
      { path: "mrbgems/picoruby-regexp/mrblib/regexp.rb", type: "blob", size: 11302, sha: "b" },
      { path: "mrbgems/picoruby-net/mrblib/net.rb", type: "blob", size: 5, sha: "b" },
      { path: "lib/regexp-mrblib", type: "commit", sha: "c" },
    ];
    const fetcher = fake({
      ...PUBLIC,
      [`${REPO}/git/trees/HEAD?recursive=1`]: { truncated: false, tree },
      [`${REPO}/git/trees/feature%2Fa?recursive=1`]: { truncated: true, tree: tree.slice(1, 2) },
    });
    const github = gitHub("secret", fetcher);
    expect(await github.files("picoruby/picoruby", "", "Regexp mrblib")).toBe(
      "mrbgems/picoruby-regexp/mrblib/regexp.rb（11302バイト）\nlib/regexp-mrblib（サブモジュール）",
    );
    expect(await github.files("picoruby/picoruby", "", "no such")).toBe("（合うファイルはありません）");
    expect(await github.files("picoruby/picoruby", "feature/a", "")).toContain("途中までしか返していません");
    await expect(github.files("picoruby/picoruby", "gone", "")).rejects.toThrow("gone はありません");
  });

  it("tells how many files it left out", async () => {
    const tree = Array.from({ length: MAX_LISTED + 3 }, (_, i) => ({ path: `f${i}`, type: "blob", size: 1, sha: "b" }));
    const github = gitHub("secret", fake({ ...PUBLIC, [`${REPO}/git/trees/HEAD?recursive=1`]: { truncated: false, tree } }));
    const lines = (await github.files("picoruby/picoruby", "", "")).split("\n");
    expect(lines).toHaveLength(MAX_LISTED + 1);
    expect(lines.at(-1)).toContain("ほかに3件");
  });

  it("reads a file, and goes on from a line", async () => {
    const long = `${"あ".repeat(MAX_PAGE - 10)}\n二行目\n三行目は次へ、ながい\n四`;
    const github = gitHub(
      "secret",
      fake({
        ...PUBLIC,
        [`${REPO}/contents/a%20b/%E3%81%82.rb?ref=v1`]: file("# 日本語\nputs 1\n"),
        [`${REPO}/contents/long.rb`]: file(long),
        [`${REPO}/contents/line.rb`]: file(`${"x".repeat(MAX_PAGE + 5)}\nend`),
      }),
    );
    expect(await github.read("picoruby/picoruby", "v1", "a b/あ.rb", 1)).toBe("# 日本語\nputs 1\n");
    const first = await github.read("picoruby/picoruby", "", "long.rb", 1);
    expect(first).toMatch(/二行目\n（続きは start_line: 3）$/);
    expect(await github.read("picoruby/picoruby", "", "long.rb", 3)).toBe("三行目は次へ、ながい\n四");
    await expect(github.read("picoruby/picoruby", "", "long.rb", 9)).rejects.toThrow("4行まで");
    expect(await github.read("picoruby/picoruby", "", "line.rb", 1)).toMatch(/省きました）\n（続きは start_line: 2）$/);
  });

  it("tells what is not a text file", async () => {
    const github = gitHub(
      "secret",
      fake({
        ...PUBLIC,
        [`${REPO}/contents/src`]: [{ path: "src/a.c", type: "file" }, { path: "src/hal", type: "dir" }],
        [`${REPO}/contents/sub`]: { type: "submodule", path: "sub", size: 0, submodule_git_url: "https://github.com/a/b", sha: "abc" },
        [`${REPO}/contents/a.png`]: { ...file(""), content: btoa("\x89PNG\x00") },
        [`${REPO}/contents/big.c`]: { type: "file", path: "big.c", size: 2_000_000, encoding: "none", content: "", sha: "s" },
      }),
    );
    expect(await github.read("picoruby/picoruby", "", "src/", 1)).toContain("src/a.c\nsrc/hal/");
    expect(await github.read("picoruby/picoruby", "", "sub", 1)).toContain("https://github.com/a/b、コミット: abc");
    await expect(github.read("picoruby/picoruby", "", "a.png", 1)).rejects.toThrow("UTF-8");
    await expect(github.read("picoruby/picoruby", "", "big.c", 1)).rejects.toThrow("大きすぎて");
    await expect(github.read("picoruby/picoruby", "", "gone.rb", 1)).rejects.toThrow("github_files で場所を探して");
  });

  it("searches the code only with a token", async () => {
    const url = `${API}/search/code?per_page=20&q=${encodeURIComponent("def gsub repo:picoruby/picoruby")}`;
    const items = [
      { path: "a.rb", repository: { private: false }, text_matches: [{ fragment: "def gsub(x)" }] },
      { path: "hidden.rb", repository: { private: true }, text_matches: [{ fragment: "hidden" }] },
    ];
    const fetcher = fake({ ...PUBLIC, [url]: { items } });
    expect(await gitHub("secret", fetcher).search("picoruby/picoruby", "def gsub")).toBe("## a.rb\ndef gsub(x)");
    const without = fake({});
    await expect(gitHub(undefined, without).search("picoruby/picoruby", "gsub")).rejects.toThrow(UnsentError);
    expect(without).not.toHaveBeenCalled();
  });

  it("refuses names that lead elsewhere before a request goes out", async () => {
    const fetcher = fake({});
    const github = gitHub("secret", fetcher);
    for (const repo of ["picoruby", "../user", "a/..", "a/b/c", "a/b?x=1", ""]) await expect(github.files(repo, "", ""), repo).rejects.toThrow(UnsentError);
    await expect(github.read("a/b", "", "x/../../../../user", 1)).rejects.toThrow(UnsentError);
    await expect(github.files("a/b", "..", "")).rejects.toThrow(UnsentError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends no more requests once the job ended", async () => {
    const answers = { ...PUBLIC, [`${REPO}/contents/a.rb`]: file("x"), [`${REPO}/git/trees/HEAD?recursive=1`]: { truncated: false, tree: [] } };
    const calls = [
      (github: ReturnType<typeof gitHub>) => github.files("picoruby/picoruby", "", ""),
      (github: ReturnType<typeof gitHub>) => github.read("picoruby/picoruby", "", "a.rb", 1),
      (github: ReturnType<typeof gitHub>) => github.search("picoruby/picoruby", "x"),
    ];
    for (const call of calls) {
      const fetcher = fake(answers);
      // The job is stopped while GitHub tells whether the repository is public.
      const github = gitHubFor("secret", async () => fetcher.mock.calls.length === 0, fetcher);
      await expect(call(github)).rejects.toThrow(StoppedError);
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual([REPO]);
    }
  });

  it("does not read a private repository", async () => {
    const fetcher = fake({ [REPO]: { private: true } });
    await expect(gitHub("secret", fetcher).read("picoruby/picoruby", "", "a.rb", 1)).rejects.toThrow("公開リポジトリはありません");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("sends the token only to the API, also after a redirect", async () => {
    const to = (location: string) => () => new Response(null, { status: 301, headers: { location } });
    const renamed = fake({ [REPO]: to(`${API}/repositories/1`), [`${API}/repositories/1`]: { private: false }, [`${REPO}/contents/a.rb`]: file("x") });
    expect(await gitHub("secret", renamed).read("picoruby/picoruby", "", "a.rb", 1)).toBe("x");
    for (const [, init] of renamed.mock.calls) expect(new Headers(init?.headers).get("authorization")).toBe("Bearer secret");
    const away = fake({ [REPO]: to("https://example.com/") });
    await expect(gitHub("secret", away).files("picoruby/picoruby", "", "")).rejects.toThrow("リダイレクト");
    expect(away).toHaveBeenCalledTimes(1);
    const without = fake({ ...PUBLIC, [`${REPO}/contents/a.rb`]: file("x") });
    await gitHub("", without).read("picoruby/picoruby", "", "a.rb", 1);
    expect(new Headers(without.mock.calls[0][1]?.headers).has("authorization")).toBe(false);
  });

  it("tells a limit and a bad token apart, and logs them without the token", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const refusal = (status: number, headers: Record<string, string> = {}) =>
      gitHub("secret", fake({ [REPO]: () => new Response("{}", { status, headers }) })).files("picoruby/picoruby", "", "");
    await expect(refusal(403, { "x-ratelimit-remaining": "0" })).rejects.toThrow("上限");
    await expect(refusal(429)).rejects.toThrow("上限");
    await expect(refusal(401)).rejects.toThrow("トークン");
    await expect(refusal(403)).rejects.toThrow("403");
    expect(log).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    log.mockRestore();
  });
});
