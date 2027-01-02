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

  // Writes a post, as a reply with `replyTo`, and returns its id, or null when
  // there is no such post to reply to.
  async write(author: Member, body: string, replyTo: number | null = null): Promise<number | null> {
    if (replyTo === null) {
      const row = await this.db
        .prepare("INSERT INTO verse_posts (author, body, created_at) VALUES (?, ?, ?) RETURNING id")
        .bind(author, body, this.now())
        .first<{ id: number }>();
      return row!.id;
    }
    const [inserted] = await this.db.batch<{ id: number }>([
      this.db
        .prepare(
          `INSERT INTO verse_posts (author, body, reply_to, root_id, created_at)
           SELECT ?1, ?2, id, COALESCE(root_id, id), ?3 FROM verse_posts WHERE id = ?4 AND deleted_at IS NULL RETURNING id`,
        )
        .bind(author, body, this.now(), replyTo),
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
        `SELECT p.id, p.author, p.body, p.reply_to AS replyTo, p.root_id AS rootId, p.created_at AS createdAt,
           p.deleted_at IS NOT NULL AS deleted, (r.post_id IS NOT NULL OR p.author = ?1) AS read
         FROM verse_posts p LEFT JOIN verse_reads r ON r.reader = ?1 AND r.post_id = p.id
         WHERE p.id IN (SELECT value FROM json_each(?2)) OR p.root_id IN (SELECT value FROM json_each(?2))
         ORDER BY p.id`,
      )
      .bind(reader, JSON.stringify(rootIds))
      .all<PostRow>();
    const threads = new Map<number, Thread>();
    for (const { rootId, deleted, read, ...post } of results) {
      const thread = threads.get(rootId ?? post.id) ?? [];
      thread.push({ ...post, deleted: deleted === 1, read: read === 1 });
      threads.set(rootId ?? post.id, thread);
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
