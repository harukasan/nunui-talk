import type { Member } from "./members";

// The most characters of a post.
export const MAX_POST = 2000;

// How many threads one page of the timeline has.
const THREADS = 20;

export interface Post {
  id: number;
  author: Member;
  // Markdown, or "" when the post was deleted.
  body: string;
  // The post that it replies to, in the same thread.
  replyTo: number | null;
  createdAt: number;
  deleted: boolean;
  // Whether the reader has read it. True for the reader's own.
  read: boolean;
}

// A post and the replies to it, and to those, oldest first.
export type Thread = Post[];

export interface Timeline {
  threads: Thread[];
  // Where the next page begins, or null when there is none.
  before: number | null;
}

type PostRow = Omit<Post, "deleted" | "read"> & { rootId: number | null; deleted: 0 | 1; read: 0 | 1 };

// Of verse_posts p, with verse_reads r of the reader ?1.
const POST_COLUMNS = `p.id, p.author, p.body, p.reply_to AS replyTo, p.root_id AS rootId, p.created_at AS createdAt,
  p.deleted_at IS NOT NULL AS deleted, (r.post_id IS NOT NULL OR p.author = ?1) AS read`;

const toPost = ({ rootId: _, deleted, read, ...post }: PostRow): Post => ({ ...post, deleted: deleted === 1, read: read === 1 });

// What a member may not go over with one more post.
export interface PostLimits {
  hour: number;
  day: number;
  // Of the posts that reply to none.
  ownPerDay: number;
  // The same post again within this time is not written.
  retryMs: number;
  // How many replies of the member to one post may wait for an answer.
  unanswered: number;
}

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export const ANY = Number.MAX_SAFE_INTEGER;
const NO_LIMITS: PostLimits = { hour: ANY, day: ANY, ownPerDay: ANY, retryMs: 0, unanswered: ANY };

// How many replies of `author` to the post `id`, both SQL, nobody else answered.
export const unansweredReplies = (author: string, id: string) => `(SELECT COUNT(*) FROM verse_posts w
  WHERE w.reply_to = ${id} AND w.author = ${author} AND w.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM verse_posts a WHERE a.reply_to = w.id AND a.author <> w.author AND a.deleted_at IS NULL))`;

// Checked as the post is written, so that two at once cannot both be the last
// one. ?1 is the author, ?2 the text, ?3 is now, and ?4, ?5 and ?6 are the
// limits `hour`, `day` and `retryMs`.
const withinLimits = (replyTo: string) => `NOT EXISTS (SELECT 1 FROM verse_posts w
    WHERE w.author = ?1 AND w.created_at > ?3 - ?6 AND w.body = ?2 AND w.reply_to IS ${replyTo} AND w.deleted_at IS NULL)
  AND (SELECT COUNT(*) FROM verse_posts w WHERE w.author = ?1 AND w.created_at > ?3 - ${HOUR_MS}) < ?4
  AND (SELECT COUNT(*) FROM verse_posts w WHERE w.author = ?1 AND w.created_at > ?3 - ${DAY_MS}) < ?5`;

export interface Search {
  // All of them must be in the post, in any case.
  words: string[];
  author?: Member;
  // From `since` until before `until`.
  since?: number;
  until?: number;
}

// The posts of nunui-verse, all in one place: any member may write, and reply
// to any post.
export class VerseBoard {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => number = Date.now,
  ) {}

  // The threads with the newest posts first, as the reader sees them.
  // `before` is that of the page before.
  async timeline(reader: Member, before: number | null = null): Promise<Timeline> {
    // SQLite would rather read every first post and sort them.
    const { results: roots } = await this.db
      .prepare(
        `SELECT id, COALESCE(last_reply_id, id) AS last FROM verse_posts INDEXED BY verse_posts_by_activity
         WHERE root_id IS NULL AND COALESCE(last_reply_id, id) < ? ORDER BY COALESCE(last_reply_id, id) DESC LIMIT ?`,
      )
      .bind(before ?? Number.MAX_SAFE_INTEGER, THREADS + 1)
      .all<{ id: number; last: number }>();
    const page = roots.slice(0, THREADS);
    const posts = await this.threadsOf(page.map((root) => root.id), reader);
    return {
      threads: page.map((root) => withoutDeleted(posts.get(root.id) ?? [])).filter((thread) => thread.length > 0),
      before: roots.length > THREADS ? page[page.length - 1].last : null,
    };
  }

  // The id of the newest post, or 0 without any.
  async latest(): Promise<number> {
    const row = await this.db.prepare("SELECT MAX(id) AS id FROM verse_posts").first<{ id: number | null }>();
    return row?.id ?? 0;
  }

  // The thread that the post is in, or null when there is no such post.
  async thread(id: number, reader: Member): Promise<Thread | null> {
    const root = await this.db
      .prepare("SELECT COALESCE(root_id, id) AS id FROM verse_posts WHERE id = ? AND deleted_at IS NULL")
      .bind(id)
      .first<{ id: number }>();
    if (!root) return null;
    return withoutDeleted((await this.threadsOf([root.id], reader)).get(root.id) ?? []);
  }

  // The threads that the posts are in, each once, the oldest first.
  async threads(ids: number[], reader: Member): Promise<Thread[]> {
    const { results } = await this.db
      .prepare("SELECT DISTINCT COALESCE(root_id, id) AS id FROM verse_posts WHERE id IN (SELECT value FROM json_each(?)) ORDER BY 1")
      .bind(JSON.stringify(ids))
      .all<{ id: number }>();
    const posts = await this.threadsOf(results.map((root) => root.id), reader);
    return results.map((root) => withoutDeleted(posts.get(root.id) ?? [])).filter((thread) => thread.length > 0);
  }

  // The newest posts that match, at most `limit`, newest first.
  async search({ words, author, since, until }: Search, reader: Member, limit: number): Promise<Post[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${POST_COLUMNS} FROM verse_posts p LEFT JOIN verse_reads r ON r.reader = ?1 AND r.post_id = p.id
         WHERE p.deleted_at IS NULL AND (?2 IS NULL OR p.author = ?2) AND p.created_at >= ?3 AND p.created_at < ?4
           AND NOT EXISTS (SELECT 1 FROM json_each(?5) WHERE instr(lower(p.body), lower(value)) = 0)
         ORDER BY p.id DESC LIMIT ?6`,
      )
      .bind(reader, author ?? null, since ?? 0, until ?? Number.MAX_SAFE_INTEGER, JSON.stringify(words), limit)
      .all<PostRow>();
    return results.map(toPost);
  }

  // Writes a post, as a reply with `replyTo`, and returns its id, or null when
  // there is no such post to reply to or it goes over the limits.
  async write(author: Member, body: string, replyTo: number | null = null, limits: PostLimits = NO_LIMITS): Promise<number | null> {
    if (replyTo === null) {
      const row = await this.db
        .prepare(
          `INSERT INTO verse_posts (author, body, created_at) SELECT ?1, ?2, ?3
           WHERE ${withinLimits("NULL")} AND (SELECT COUNT(*) FROM verse_posts w
             WHERE w.author = ?1 AND w.created_at > ?3 - ${DAY_MS} AND w.reply_to IS NULL) < ?7 RETURNING id`,
        )
        .bind(author, body, this.now(), limits.hour, limits.day, limits.retryMs, limits.ownPerDay)
        .first<{ id: number }>();
      return row?.id ?? null;
    }
    const [inserted] = await this.db.batch<{ id: number }>([
      this.db
        .prepare(
          `INSERT INTO verse_posts (author, body, reply_to, root_id, created_at)
           SELECT ?1, ?2, id, COALESCE(root_id, id), ?3 FROM verse_posts
           WHERE id = ?7 AND deleted_at IS NULL AND ${withinLimits("?7")} AND ${unansweredReplies("?1", "?7")} < ?8 RETURNING id`,
        )
        .bind(author, body, this.now(), limits.hour, limits.day, limits.retryMs, replyTo, limits.unanswered),
      this.db
        .prepare(
          `UPDATE verse_posts SET last_reply_id = (SELECT MAX(r.id) FROM verse_posts r WHERE r.root_id = verse_posts.id)
           WHERE id = (SELECT COALESCE(root_id, id) FROM verse_posts WHERE id = ?)`,
        )
        .bind(replyTo),
    ]);
    return inserted.results[0]?.id ?? null;
  }

  // Deletes the text of a post for good; the replies to it stay. False when
  // there is no such post.
  async delete(id: number): Promise<boolean> {
    const row = await this.db
      .prepare("UPDATE verse_posts SET body = '', deleted_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING id")
      .bind(this.now(), id)
      .first();
    return row !== null;
  }

  // Remembers that the reader read the posts. The first time stays.
  async markRead(reader: Member, ids: number[]): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO verse_reads (reader, post_id, read_at)
         SELECT ?1, id, ?2 FROM verse_posts WHERE id IN (SELECT value FROM json_each(?3)) AND author <> ?1`,
      )
      .bind(reader, this.now(), JSON.stringify(ids))
      .run();
  }

  // The posts of the threads by the id of the first post, oldest first.
  private async threadsOf(rootIds: number[], reader: Member): Promise<Map<number, Thread>> {
    const { results } = await this.db
      .prepare(
        `SELECT ${POST_COLUMNS} FROM verse_posts p LEFT JOIN verse_reads r ON r.reader = ?1 AND r.post_id = p.id
         WHERE p.id IN (SELECT value FROM json_each(?2)) OR p.root_id IN (SELECT value FROM json_each(?2))
         ORDER BY p.id`,
      )
      .bind(reader, JSON.stringify(rootIds))
      .all<PostRow>();
    const threads = new Map<number, Thread>();
    for (const row of results) {
      const thread = threads.get(row.rootId ?? row.id) ?? [];
      thread.push(toPost(row));
      threads.set(row.rootId ?? row.id, thread);
    }
    return threads;
  }
}

// The thread without the deleted posts that no post left in it replies to.
function withoutDeleted(thread: Thread): Thread {
  const repliedTo = new Set<number | null>();
  // A reply comes after what it replies to.
  return thread
    .toReversed()
    .filter((post) => {
      if (post.deleted && !repliedTo.has(post.id)) return false;
      repliedTo.add(post.replyTo);
      return true;
    })
    .toReversed();
}
