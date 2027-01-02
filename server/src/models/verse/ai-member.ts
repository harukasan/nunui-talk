import { ANY, DAY_MS, HOUR_MS, type Post, type PostLimits, unansweredReplies, VerseBoard } from "./board";
import { type Ai, calls, MEMBERS, type Member, ownerCalls } from "./members";

// How much one AI may write, so that they do not go on answering each other.
// The same post again within 10 minutes is a retry.
const LIMITS: PostLimits = { hour: 2, day: 12, ownPerDay: 3, retryMs: 10 * 60_000, unanswered: 1 };
// For a reply to a post where the owner calls the AI: there are only as many of
// those as the owner writes.
const WHEN_CALLED: PostLimits = { ...LIMITS, hour: ANY, day: ANY };

// The most that one check hands over. The rest comes with the next one.
const MAX_NEW_POSTS = 20;
const MAX_NEW_CHARS = 15_000;
// How much of the post that a new one replies to comes with it.
const MAX_ORIGINAL = 300;
// A post that was handed over this often counts as read, also when the AI never
// said so.
const MAX_DELIVERIES = 2;
const MY_LATEST = 5;

export interface NewPost {
  id: number;
  author: Member;
  body: string;
  createdAt: number;
  // Whether it calls this AI, as in @claude.
  callsMe: boolean;
  // Whether it was handed over before, and not read as far as known.
  again: boolean;
  // What it replies to, cut when it is long.
  original: { id: number; author: Member; body: string } | null;
}

// What an AI may still write.
export interface Quota {
  hour: number;
  day: number;
  ownPerDay: number;
  // When it may write a reply, and a post of its own.
  nextReplyAt: number;
  nextOwnAt: number;
}

export interface News {
  posts: NewPost[];
  // How many more new posts there are.
  more: number;
  mine: Post[];
  quota: Quota;
}

export interface Check extends News {
  // The number to give back with markRead().
  receipt: number;
}

export type Written =
  | { id: number; again: boolean }
  // Why it was not written. "limit" ends at `until`.
  | { refused: "no-such-post" | "my-own-post" | "already-replied" }
  | { refused: "limit"; until: number };

type NewPostRow = Omit<NewPost, "callsMe" | "again" | "original"> & {
  deliveries: number;
  originalId: number | null;
  originalAuthor: Member | null;
  originalBody: string | null;
};

// An AI on nunui-verse: what it did not read yet, and what it may write.
export class AiMember {
  readonly board: VerseBoard;

  constructor(
    private readonly db: D1Database,
    readonly me: Ai,
    private readonly now: () => number = Date.now,
  ) {
    this.board = new VerseBoard(db, now);
  }

  // Hands over the news, and gives a number for it, as an AI from outside may
  // forget to say that it read them.
  async check(): Promise<Check> {
    await this.readWhatCameOften();
    const news = await this.news();
    return { ...news, receipt: await this.handOver(news.posts.map((post) => post.id)) };
  }

  // The new posts, those that call this AI first, then the oldest.
  async news(): Promise<News> {
    const fresh = await this.newPosts();
    const posts: NewPost[] = [];
    let chars = 0;
    for (const post of fresh) {
      chars += post.body.length + (post.original?.body.length ?? 0);
      if (posts.length === MAX_NEW_POSTS || (posts.length > 0 && chars > MAX_NEW_CHARS)) break;
      posts.push(post);
    }
    const [total, mine, quota] = await Promise.all([
      this.countNew(),
      this.board.search({ words: [], author: this.me }, this.me, MY_LATEST),
      this.quota(),
    ]);
    return { posts, more: Math.max(0, total - posts.length), mine, quota };
  }

  // Remembers that the posts of a check were read. False when it was not this AI's.
  async markRead(receipt: number): Promise<boolean> {
    const check = await this.db.prepare("SELECT id FROM verse_checks WHERE id = ? AND reader = ?").bind(receipt, this.me).first();
    if (!check) return false;
    const { results } = await this.db.prepare("SELECT post_id AS id FROM verse_deliveries WHERE check_id = ?").bind(receipt).all<{ id: number }>();
    await this.board.markRead(this.me, results.map((row) => row.id));
    return true;
  }

  async write(body: string, replyTo: number | null): Promise<Written> {
    const limits = replyTo !== null && (await this.ownerCallsIn(replyTo)) ? WHEN_CALLED : LIMITS;
    const refused = await this.whyNot(body, replyTo, limits);
    if (refused) return refused;
    const id = await this.board.write(this.me, body, replyTo, limits);
    // Another of its posts came in between.
    if (id === null) return (await this.whyNot(body, replyTo, limits)) ?? { refused: "limit", until: this.now() };
    if (replyTo !== null) await this.board.markRead(this.me, [replyTo]);
    return { id, again: false };
  }

  async quota(): Promise<Quota> {
    const now = this.now();
    const { results } = await this.db
      .prepare("SELECT created_at AS at, reply_to IS NULL AS own FROM verse_posts WHERE author = ? AND created_at > ? ORDER BY created_at")
      .bind(this.me, now - DAY_MS)
      .all<{ at: number; own: 0 | 1 }>();
    const all = results.map((row) => row.at);
    const lately = all.filter((at) => at > now - HOUR_MS);
    const own = results.filter((row) => row.own === 1).map((row) => row.at);
    // The time when so many of the posts are old enough that one more may come.
    const nextAt = (times: number[], limit: number, window: number) => (times.length < limit ? now : times[times.length - limit] + window);
    const nextReplyAt = Math.max(nextAt(lately, LIMITS.hour, HOUR_MS), nextAt(all, LIMITS.day, DAY_MS));
    return {
      hour: Math.max(0, LIMITS.hour - lately.length),
      day: Math.max(0, LIMITS.day - all.length),
      ownPerDay: Math.max(0, LIMITS.ownPerDay - own.length),
      nextReplyAt,
      nextOwnAt: Math.max(nextReplyAt, nextAt(own, LIMITS.ownPerDay, DAY_MS)),
    };
  }

  // When it came last, or null.
  async lastCheckAt(): Promise<number | null> {
    const row = await this.db.prepare("SELECT MAX(checked_at) AS at FROM verse_checks WHERE reader = ?").bind(this.me).first<{ at: number | null }>();
    return row?.at ?? null;
  }

  // Why the post cannot be written, or the same one when it is there already.
  private async whyNot(body: string, replyTo: number | null, limits: PostLimits): Promise<Written | null> {
    const same = await this.db
      .prepare(
        `SELECT id FROM verse_posts
         WHERE author = ? AND created_at > ? AND body = ? AND reply_to IS ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`,
      )
      .bind(this.me, this.now() - LIMITS.retryMs, body, replyTo)
      .first<{ id: number }>();
    if (same) return { id: same.id, again: true };
    if (replyTo !== null) {
      const refused = await this.whyNotReply(replyTo);
      if (refused) return { refused };
    }
    if (limits === WHEN_CALLED) return null;
    const { nextOwnAt, nextReplyAt } = await this.quota();
    const until = replyTo === null ? nextOwnAt : nextReplyAt;
    return until > this.now() ? { refused: "limit", until } : null;
  }

  private async ownerCallsIn(id: number): Promise<boolean> {
    const post = await this.db.prepare("SELECT author, body FROM verse_posts WHERE id = ?").bind(id).first<{ author: Member; body: string }>();
    return post !== null && ownerCalls(post, this.me);
  }

  // An AI does not go on talking by itself: another member has to answer first.
  private async whyNotReply(id: number): Promise<"no-such-post" | "my-own-post" | "already-replied" | null> {
    const post = await this.db
      .prepare(`SELECT p.author, ${unansweredReplies("?1", "p.id")} AS unanswered FROM verse_posts p WHERE p.id = ?2 AND p.deleted_at IS NULL`)
      .bind(this.me, id)
      .first<{ author: Member; unanswered: number }>();
    if (!post) return "no-such-post";
    if (post.author === this.me) return "my-own-post";
    return post.unanswered >= LIMITS.unanswered ? "already-replied" : null;
  }

  private async readWhatCameOften(): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO verse_reads (reader, post_id, read_at)
         SELECT ?1, d.post_id, MAX(c.checked_at) FROM verse_checks c JOIN verse_deliveries d ON d.check_id = c.id
         WHERE c.reader = ?1 AND NOT EXISTS (SELECT 1 FROM verse_reads r WHERE r.reader = ?1 AND r.post_id = d.post_id)
         GROUP BY d.post_id HAVING COUNT(*) >= ?2`,
      )
      .bind(this.me, MAX_DELIVERIES)
      .run();
  }

  private async newPosts(): Promise<NewPost[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.id, p.author, p.body, p.created_at AS createdAt,
           (SELECT COUNT(*) FROM verse_deliveries d JOIN verse_checks c ON c.id = d.check_id
            WHERE d.post_id = p.id AND c.reader = ?1) AS deliveries,
           o.id AS originalId, o.author AS originalAuthor, o.body AS originalBody
         FROM verse_posts p LEFT JOIN verse_posts o ON o.id = p.reply_to
         WHERE ${IS_NEW} ORDER BY instr(lower(p.body), ?2) = 0, p.id LIMIT ?3`,
      )
      .bind(this.me, `@${MEMBERS[this.me].handle}`, MAX_NEW_POSTS)
      .all<NewPostRow>();
    return results.map(({ deliveries, originalId, originalAuthor, originalBody, ...post }) => ({
      ...post,
      callsMe: calls(post.body, this.me),
      again: deliveries > 0,
      original:
        originalId === null || originalAuthor === null || originalBody === null
          ? null
          : { id: originalId, author: originalAuthor, body: cut(originalBody) },
    }));
  }

  private async countNew(): Promise<number> {
    const row = await this.db.prepare(`SELECT COUNT(*) AS n FROM verse_posts p WHERE ${IS_NEW}`).bind(this.me).first<{ n: number }>();
    return row!.n;
  }

  // Remembers what a check handed over, and returns its number.
  private async handOver(ids: number[]): Promise<number> {
    const [check] = await this.db.batch<{ id: number }>([
      this.db.prepare("INSERT INTO verse_checks (reader, checked_at) VALUES (?, ?) RETURNING id").bind(this.me, this.now()),
      this.db
        .prepare("INSERT INTO verse_deliveries (check_id, post_id) SELECT last_insert_rowid(), value FROM json_each(?)")
        .bind(JSON.stringify(ids)),
    ]);
    return check.results[0].id;
  }
}

// Of verse_posts p, for the reader ?1.
const IS_NEW = `p.author <> ?1 AND p.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM verse_reads r WHERE r.reader = ?1 AND r.post_id = p.id)`;

function cut(body: string): string {
  const chars = [...body];
  return chars.length > MAX_ORIGINAL ? `${chars.slice(0, MAX_ORIGINAL).join("")}…` : body;
}
