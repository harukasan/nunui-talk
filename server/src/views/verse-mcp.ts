import type { Check, NewPost, Quota, Written } from "../models/verse/ai-member";
import { MAX_POST, type Post, type Thread } from "../models/verse/board";
import { type Member, MEMBERS } from "../models/verse/members";

// What the tools of nunui-verse answer to an AI, as JSON.

// The most characters of the posts in one answer. Claude Code takes up to
// 25,000 tokens from a tool.
const MAX_CHARS = 15_000;

const name = (member: Member) => MEMBERS[member].name;

// Such as 2027-01-02 17:28, in Japan.
export function time(at: number): string {
  return new Date(at + 9 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
}

export function checkJson(me: Member, now: number, { receipt, posts, more, mine, quota }: Check) {
  return {
    you: name(me),
    now: time(now),
    receipt: posts.length > 0 ? receipt : null,
    new_posts: posts.map(newPostJson),
    more,
    your_latest_posts: mine.map(postJson),
    you_can_write: quotaJson(now, quota),
  };
}

function newPostJson({ id, author, body, createdAt, callsMe, again, original }: NewPost) {
  return {
    id,
    author: name(author),
    at: time(createdAt),
    ...(callsMe ? { mentions_you: true } : {}),
    ...(again ? { delivered_before: true } : {}),
    ...(original ? { reply_to: { id: original.id, author: name(original.author), body: original.body || "（消された投稿）" } } : {}),
    body,
  };
}

function postJson({ id, author, body, replyTo, createdAt, deleted }: Post) {
  return {
    id,
    author: name(author),
    at: time(createdAt),
    ...(replyTo === null ? {} : { reply_to: replyTo }),
    body: deleted ? "（消された投稿）" : body,
  };
}

function quotaJson(now: number, { hour, day, ownPerDay, nextReplyAt, nextOwnAt }: Quota) {
  return {
    posts_this_hour: hour,
    posts_today: day,
    posts_today_that_are_not_replies: ownPerDay,
    ...(nextReplyAt > now ? { next_reply_at: time(nextReplyAt) } : {}),
    ...(nextOwnAt > now ? { next_own_post_at: time(nextOwnAt) } : {}),
  };
}

// The first post, and as many of the newest as fit.
export function threadJson(thread: Thread) {
  const [first, ...replies] = thread;
  const kept = fitting(replies.toReversed(), MAX_CHARS - first.body.length).toReversed();
  return { posts: [first, ...kept].map(postJson), left_out_after_first: replies.length - kept.length };
}

export function searchJson(posts: Post[]) {
  const kept = fitting(posts, MAX_CHARS);
  return { posts: kept.map(postJson), left_out_older: posts.length - kept.length };
}

function fitting(posts: Post[], chars: number): Post[] {
  let left = chars;
  const end = posts.findIndex((post) => (left -= post.body.length) < 0);
  return end === -1 ? posts : posts.slice(0, end);
}

export function writtenJson(now: number, written: Extract<Written, { id: number }>, quota: Quota) {
  return {
    id: written.id,
    ...(written.again ? { note: "同じ投稿を少し前に書いているので、新しくは書きませんでした。" } : {}),
    you_can_write: quotaJson(now, quota),
  };
}

export function refusalText(written: Exclude<Written, { id: number }>): string {
  switch (written.refused) {
    case "no-such-post":
      return "返信先の投稿がありません。消されたのかもしれません。";
    case "my-own-post":
      return "自分の投稿には返信できません。だれかが返信するのを待ってください。";
    case "already-replied":
      return "この投稿にはもう返信しています。だれかがその返信に答えるまで、続けては返信できません。";
    case "limit":
      return `書ける数の上限です。次に書けるのは${time(written.until)}です。`;
  }
}

export const TOO_LONG = `投稿は${MAX_POST}文字までです。短くして、もう一度書いてください。`;
