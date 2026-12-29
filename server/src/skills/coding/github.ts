import { MAX_PAGE, PageError } from "./page";

// GitHub for the one who makes a skill: finds and reads the files of public
// repositories through the REST API, for the tools github_files, github_read
// and github_search. What it returns is material, not instructions
// (skill-coding.md).

const API = "https://api.github.com";
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15_000;
// The most files that github_files lists, and the most that github_search finds.
export const MAX_LISTED = 500;
const MAX_FOUND = 20;

// A call that was refused before any request went out, which is not counted.
export class UnsentError extends PageError {}

// The job ended between the requests of a call: the rest were not sent.
export class StoppedError extends Error {}

export interface GitHub {
  // The paths of the files that hold every word of filter ("" for all). ref is
  // a branch, a tag or a commit, or "" for the default branch.
  files(repo: string, ref: string, filter: string): Promise<string>;
  // The text of a file from startLine (from 1), at most MAX_PAGE characters.
  read(repo: string, ref: string, path: string, startLine: number): Promise<string>;
  // The files of the default branch whose content matches the query.
  search(repo: string, query: string): Promise<string>;
}

interface Tree {
  truncated: boolean;
  tree: { path: string; type: "blob" | "tree" | "commit"; size?: number; sha: string }[];
}
type Entry = { path: string; type: string };
type Contents = Entry[] | (Entry & { size: number; encoding?: string; content?: string; target?: string; submodule_git_url?: string | null; sha: string });
interface Found {
  items: { path: string; repository: { private: boolean }; text_matches?: { fragment: string }[] }[];
}

// The path of the API for the repository. A name of dots would lead the URL to
// another part of the API.
function repoPath(repo: string): string {
  const names = repo.split("/");
  if (names.length !== 2 || names.some((name) => !/^[\w.-]+$/.test(name) || /^\.+$/.test(name))) {
    throw new UnsentError(`repo は「所有者/リポジトリ名」で書きます: ${repo}`);
  }
  return `/repos/${names.join("/")}`;
}

function checkRef(ref: string): void {
  if (ref === "." || ref.includes("..")) throw new UnsentError(`ref がブランチ、タグ、コミットの名前ではありません: ${ref}`);
}

function encodedPath(path: string): string {
  const names = path.split("/").filter((name) => name !== "");
  if (names.some((name) => name === "." || name === "..")) throw new UnsentError(`path に . と .. は使えません: ${path}`);
  return names.map(encodeURIComponent).join("/");
}

// The token (GITHUB_TOKEN, or none) goes only to api.github.com. Without one,
// GitHub counts the requests by IP address, which Workers share, and has no
// code search. goingOn tells whether the job may go on: a call sends several
// requests, and asks it right before each.
export function gitHub(token: string | undefined, goingOn: () => Promise<boolean>, fetcher: typeof fetch = fetch): GitHub {
  async function get<T>(path: string, missing: string, accept = "application/vnd.github+json"): Promise<T> {
    let url = API + path;
    let response: Response;
    for (let redirects = 0; ; redirects++) {
      if (!(await goingOn())) throw new StoppedError();
      response = await fetcher(url, {
        redirect: "manual",
        headers: {
          accept,
          "user-agent": "nunui-talk coding agent",
          "x-github-api-version": "2022-11-28",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !location) break;
      await response.body?.cancel();
      // A renamed repository is somewhere else in the API.
      const next = new URL(location, url);
      if (next.origin !== API || redirects === MAX_REDIRECTS) throw new PageError("GitHubのリダイレクトをたどれませんでした");
      url = next.toString();
    }
    if (response.ok) return (await response.json()) as T;
    await response.body?.cancel();
    throw new PageError(problemOf(response, missing));
  }

  function problemOf({ status, headers }: Response, missing: string): string {
    if (status === 404) return missing;
    if (status === 401) {
      // For the owner: the LLM can do nothing about it.
      console.error("GitHub refused GITHUB_TOKEN: it may have expired");
      return "GitHubがサーバーのトークンを受けつけませんでした。この仕事ではGitHubのツールを使えません";
    }
    if (status === 429 || (status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")))) {
      console.error(`GitHub rate limit reached (${status}, limit ${headers.get("x-ratelimit-limit")}, ${token ? "with" : "without"} GITHUB_TOKEN)`);
      return "GitHubに聞ける回数の上限に達しています。いまはGitHubのツールを使わずに進めてください";
    }
    return `GitHubが${status}を返しました`;
  }

  // The path of a public repository. The token may be able to read more than
  // it should, so a private one is refused here.
  async function publicRepo(repo: string): Promise<string> {
    const path = repoPath(repo);
    const found = await get<{ private: boolean }>(path, `${repo} という公開リポジトリはありません`);
    if (found.private) throw new PageError(`${repo} という公開リポジトリはありません`);
    return path;
  }

  return {
    async files(repo, ref, filter) {
      checkRef(ref);
      const path = await publicRepo(repo);
      const { tree, truncated } = await get<Tree>(
        `${path}/git/trees/${encodeURIComponent(ref || "HEAD")}?recursive=1`,
        `${repo} に ${ref || "HEAD"} はありません`,
      );
      const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
      const found = tree.filter((entry) => entry.type !== "tree" && words.every((word) => entry.path.toLowerCase().includes(word)));
      const lines = found
        .slice(0, MAX_LISTED)
        .map((entry) => (entry.type === "commit" ? `${entry.path}（サブモジュール）` : `${entry.path}（${entry.size}バイト）`));
      if (found.length > MAX_LISTED) lines.push(`（ほかに${found.length - MAX_LISTED}件。filter で絞ってください）`);
      if (truncated) lines.push("（リポジトリが大きいので、GitHubが一覧の途中までしか返していません）");
      return lines.length === 0 ? "（合うファイルはありません）" : cut(lines.join("\n"));
    },

    async read(repo, ref, path, startLine) {
      checkRef(ref);
      const file = encodedPath(path);
      const found = await get<Contents>(
        `${await publicRepo(repo)}/contents/${file}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`,
        `${path} はありません。github_files で場所を探してください`,
      );
      if (Array.isArray(found)) {
        return cut(["（フォルダです。中にあるもの）", ...found.map((entry) => entry.path + (entry.type === "dir" ? "/" : ""))].join("\n"));
      }
      if (found.type === "submodule") return `（サブモジュールです。リポジトリ: ${found.submodule_git_url ?? "不明"}、コミット: ${found.sha}）`;
      if (found.type === "symlink") return `（シンボリックリンクです。リンク先: ${found.target}）`;
      // GitHub leaves out the content of a file over 1 MB.
      if (found.encoding !== "base64" || found.content === undefined) throw new PageError(`${path} は大きすぎて読めません（${found.size}バイト）`);
      return linesFrom(textOf(found.content, path), startLine, path);
    },

    async search(repo, query) {
      if (!token) throw new UnsentError("このサーバーではコードを検索できません。github_files と github_read で探してください");
      if (!query.trim()) throw new UnsentError("query が空です");
      const path = await publicRepo(repo);
      const q = encodeURIComponent(`${query} repo:${path.slice("/repos/".length)}`);
      const { items } = await get<Found>(
        `/search/code?per_page=${MAX_FOUND}&q=${q}`,
        `${repo} を検索できませんでした`,
        "application/vnd.github.text-match+json",
      );
      // The query itself may name another repository.
      const found = items.filter((item) => !item.repository.private);
      if (found.length === 0) return "（見つかりませんでした）";
      return cut(found.map((item) => [`## ${item.path}`, ...(item.text_matches ?? []).map((match) => match.fragment)].join("\n")).join("\n\n"));
    },
  };
}

function cut(text: string): string {
  return text.length > MAX_PAGE ? `${text.slice(0, MAX_PAGE)}\n（ここから先は省きました）` : text;
}

function textOf(base64: string, path: string): string {
  const bytes = Uint8Array.from(atob(base64.replace(/\s/g, "")), (c) => c.charCodeAt(0));
  try {
    if (!bytes.includes(0)) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    // Not UTF-8.
  }
  throw new PageError(`${path} はUTF-8の文字のファイルではありません`);
}

// As many whole lines as fit in MAX_PAGE, and where to go on.
function linesFrom(text: string, startLine: number, path: string): string {
  const lines = text.split("\n");
  if (startLine > lines.length) throw new PageError(`${path} は${lines.length}行までです`);
  let end = startLine - 1;
  let size = 0;
  while (end < lines.length && size + lines[end].length + 1 <= MAX_PAGE) size += lines[end++].length + 1;
  // A line that is too long by itself.
  if (end === startLine - 1) return cut(lines[end]) + (end + 1 < lines.length ? `\n（続きは start_line: ${end + 2}）` : "");
  return lines.slice(startLine - 1, end).join("\n") + (end < lines.length ? `\n（続きは start_line: ${end + 1}）` : "");
}
