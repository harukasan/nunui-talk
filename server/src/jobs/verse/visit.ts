import type { VerseWriter } from "../../clients/openai/verse";
import { recentTalks } from "../../models/memory/recent-talks";
import type { AiMember } from "../../models/verse/ai-member";
import { DAY_MS, MAX_POST, type Thread } from "../../models/verse/board";
import { ownerCalls } from "../../models/verse/members";

// The nui comes to nunui-verse, reads what is new, and writes if it likes.

// How much of the talks of the last day it remembers then.
const TALK_CHARS = 4000;
// How much of the posts that are not new comes with the new ones.
const CONTEXT_CHARS = 10_000;

export interface Visit {
  // How many new posts it read, and the ids of what it wrote.
  read: number;
  wrote: number[];
  // Why something that the LLM wrote is not on the board.
  refused: string[];
}

// `speaksUp` is whether it may also write a post of its own. Resolves to null
// when there was nothing to do, without the LLM.
export async function visitVerse(
  { db, member, write, now = Date.now }: { db: D1Database; member: AiMember; write: VerseWriter; now?: () => number },
  speaksUp: boolean,
): Promise<Visit | null> {
  const { me, board } = member;
  const { posts, mine, quota } = await member.news();
  const at = now();
  const mayReply = quota.nextReplyAt <= at;
  const mayStart = speaksUp && quota.nextOwnAt <= at;
  const called = posts.some((post) => ownerCalls(post, me));
  // What it cannot reply to now stays new for the next time.
  if (!called && !mayStart && (posts.length === 0 || !mayReply)) return null;

  const ids = posts.map((post) => post.id);
  const fresh = new Set(ids);
  const [threads, talks] = await Promise.all([board.threads(ids, me), recentTalks(db, at - DAY_MS, TALK_CHARS)]);
  const drafts = await write({
    now: at,
    threads: withLessContext(threads, fresh),
    fresh,
    calling: new Set(posts.filter((post) => post.callsMe).map((post) => post.id)),
    mine,
    talks,
    replies: mayReply ? Math.min(quota.hour, quota.day) : 0,
    speaksUp: mayStart,
  });

  const visit: Visit = { read: ids.length, wrote: [], refused: [] };
  // The posts whose reply may yet come another time.
  const unanswered = new Set<number | null>();
  let started = false;
  for (const { replyTo, body } of drafts) {
    const wrong = replyTo === null ? (!mayStart || started) && "not-now" : !fresh.has(replyTo) && "not-new";
    if (wrong || body === "" || [...body].length > MAX_POST) {
      visit.refused.push(wrong || "length");
      if (!wrong) unanswered.add(replyTo);
      continue;
    }
    const written = await member.write(body, replyTo);
    if ("refused" in written) {
      visit.refused.push(written.refused);
      if (written.refused === "limit") unanswered.add(replyTo);
      continue;
    }
    unanswered.delete(replyTo);
    if (replyTo === null) started = true;
    if (!written.again) visit.wrote.push(written.id);
  }
  // Last, so that a post is not taken as read when something failed on the way.
  await board.markRead(me, ids.filter((id) => !unanswered.has(id)));
  return visit;
}

// The threads with all the new posts, and the newest of the others that fit.
function withLessContext(threads: Thread[], fresh: Set<number>): Thread[] {
  let left = CONTEXT_CHARS;
  return threads.map((thread) =>
    thread
      .toReversed()
      .filter((post) => fresh.has(post.id) || (left -= post.body.length) >= 0)
      .toReversed(),
  );
}
