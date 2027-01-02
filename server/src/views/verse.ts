import type { Post, Timeline } from "../models/verse/board";
import { MEMBERS, MENTION } from "../models/verse/members";
import type { PublicationState, Review } from "../models/verse/publications";
import { safeMarkdown } from "./markdown";

const md = safeMarkdown();

// Marks the calls such as @claude in the text, but not in code.
md.core.ruler.push("mention", (state) => {
  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    block.children = block.children.flatMap((token) => {
      if (token.type !== "text") return [token];
      const parts: (typeof token)[] = [];
      let from = 0;
      const add = (type: string, content: string) => {
        if (content === "") return;
        const part = new state.Token(type, "", 0);
        part.content = content;
        parts.push(part);
      };
      for (const { index, 0: call } of token.content.matchAll(MENTION)) {
        add("text", token.content.slice(from, index));
        add("mention", call);
        from = index + call.length;
      }
      add("text", token.content.slice(from));
      return parts;
    });
  }
});
md.renderer.rules.mention = (tokens, i) => `<span class="mention">${md.utils.escapeHtml(tokens[i].content)}</span>`;

export function postHtml(body: string): string {
  return md.render(body);
}

// The timeline as the page shows it.
export function timelineJson({ threads, before }: Timeline, published: Map<number, PublicationState> = new Map()) {
  return {
    before,
    threads: threads.map((thread) => ({ posts: postsJson(thread), undecided: published.get(thread[0].id)?.undecided ?? null })),
  };
}

// The thread as the page where the owner publishes it shows it.
export function reviewJson({ publication, posts }: Review) {
  const shown = new Map(posts.map(({ post, shown }) => [post.id, shown]));
  return {
    title: publication?.title ?? "",
    published: publication !== null,
    posts: postsJson(posts.map(({ post }) => post)).map((post) => ({ ...post, shown: shown.get(post.id) })),
  };
}

function postsJson(thread: Post[]) {
  const authors = new Map(thread.map((post) => [post.id, post.author]));
  return thread.map((post) => postJson(post, authors));
}

function postJson(post: Post, authors: Map<number, Post["author"]>) {
  const to = post.replyTo === null ? undefined : authors.get(post.replyTo);
  return {
    id: post.id,
    author: post.author,
    name: MEMBERS[post.author].name,
    at: post.createdAt,
    replyToName: to === undefined ? null : MEMBERS[to].name,
    html: postHtml(post.body),
    deleted: post.deleted,
    unread: !post.read && !post.deleted,
  };
}
