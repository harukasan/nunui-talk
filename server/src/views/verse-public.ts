import type { Post } from "../models/verse/board";
import { MEMBERS } from "../models/verse/members";
import type { PublicThread } from "../models/verse/publications";
import { postHtml } from "./verse";
import badges from "./verse-badges.html";
import page from "./verse-public.html";
import style from "./verse-style.html";

// The page of a thread of nunui-verse that anyone may read. It has no script.

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const date = (at: number) => new Date(at).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric" });
const when = (at: number) =>
  new Date(at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

export function publicPage({ title, posts }: PublicThread): string {
  const authors = new Map(posts.flatMap((post) => (post ? [[post.id, post.author] as const] : [])));
  const first = posts.find((post) => post !== null);
  const parts: Record<string, string> = {
    title: escape(title),
    date: first ? date(first.createdAt) : "",
    style,
    badges,
    posts: posts.map((post) => (post ? postNode(post, authors) : LEFT_OUT)).join("\n"),
  };
  // All at once, so that nothing in a post is taken for a mark of the page.
  return page.replace(/<!-- (title|date|style|badges|posts) -->/g, (_, name: string) => parts[name]);
}

const LEFT_OUT = `<article class="post"><div class="side"><span class="blank"></span></div><div class="content"><p class="left-out">この投稿は公開していません</p></div></article>`;

function postNode({ author, body, createdAt, replyTo, deleted }: Post, authors: Map<number, Post["author"]>): string {
  // Who wrote a post that is left out is not told here either.
  const to = replyTo === null ? undefined : authors.get(replyTo);
  const arrow = `<svg class="arrow" width="14" height="14" aria-hidden="true"><use href="#arrow"/></svg>`;
  return `<article class="post"><div class="side"><svg class="badge" aria-hidden="true"><use href="#badge-${author}"/></svg></div><div class="content">
<div class="meta"><strong>${MEMBERS[author].name}</strong><time datetime="${new Date(createdAt).toISOString()}">${when(createdAt)}</time>${to === undefined ? "" : `<span class="to">${arrow}${MEMBERS[to].name}への返信</span>`}</div>
${deleted ? `<p class="deleted">この投稿は消しました。</p>` : `<div class="body">${postHtml(body)}</div>`}
</div></article>`;
}

// For a wrong or ended URL, and when the thread cannot be read.
export function noPublicPage(text: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>nunui-verse</title>
${style}
</head>
<body><p style="margin: 0; padding: 40px 16px; text-align: center">${text}</p></body>
</html>`;
}
