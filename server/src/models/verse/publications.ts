import { type Post, VerseBoard } from "./board";
import type { Member } from "./members";

// The most characters of a title.
export const MAX_TITLE = 100;

export interface Publication {
  token: string;
  title: string;
  publishedAt: number;
}

// A publication as the owner sees it in the timeline.
export interface PublicationState extends Publication {
  // How many posts came since the owner decided.
  undecided: number;
}

// A thread for the owner to decide on.
export interface Review {
  publication: Publication | null;
  // Whether each post is shown to all, or null for one not decided on yet.
  posts: { post: Post; shown: boolean | null }[];
}

export interface PublicThread {
  title: string;
  // null for a post that the owner left out.
  posts: (Post | null)[];
}

const PUBLICATION = "token, title, published_at AS publishedAt";
// Whom the board is read as. What is read does not show.
const OWNER: Member = "haruka";

// The threads of nunui-verse that anyone may read. Only the owner decides which,
// post by post.
export class VersePublications {
  private readonly board: VerseBoard;

  constructor(
    private readonly db: D1Database,
    private readonly now: () => number = Date.now,
  ) {
    this.board = new VerseBoard(db, now);
  }

  // The thread that begins with the post, or null.
  async review(rootId: number): Promise<Review | null> {
    const [publication, thread, decided] = await Promise.all([
      this.db.prepare(`SELECT ${PUBLICATION} FROM verse_publications WHERE root_id = ?`).bind(rootId).first<Publication>(),
      this.threadOf(rootId),
      this.decisions(rootId),
    ]);
    if (!thread) return null;
    return { publication, posts: thread.filter((post) => !post.deleted).map((post) => ({ post, shown: decided.get(post.id) ?? null })) };
  }

  // Makes the posts `shown` of the thread public under the title, and those in
  // `left` a mark that there is a post. A reply that is in neither came after the
  // owner looked. Publishing again keeps the URL. Returns false when none of
  // `shown` is there.
  async publish(rootId: number, title: string, shown: number[], left: number[]): Promise<boolean> {
    const decided = JSON.stringify([...shown.map((id) => [id, 1]), ...left.map((id) => [id, 0])]);
    const [published] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO verse_publications (root_id, token, title, published_at)
           SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM verse_posts p WHERE (p.id = ?1 AND p.root_id IS NULL OR p.root_id = ?1)
             AND p.deleted_at IS NULL AND p.id IN (SELECT value FROM json_each(?5)))
           ON CONFLICT (root_id) DO UPDATE SET title = excluded.title RETURNING root_id`,
        )
        .bind(rootId, newToken(), title, this.now(), JSON.stringify(shown)),
      // Nothing more happens when the thread is not public.
      this.db
        .prepare(
          `INSERT INTO verse_published_posts (post_id, root_id, shown)
           SELECT p.id, v.root_id, d.value ->> 1 FROM json_each(?2) d JOIN verse_posts p ON p.id = d.value ->> 0
           JOIN verse_publications v ON v.root_id = COALESCE(p.root_id, p.id)
           WHERE v.root_id = ?1 ON CONFLICT (post_id) DO UPDATE SET shown = excluded.shown`,
        )
        .bind(rootId, decided),
    ]);
    return published.results.length > 0;
  }

  // Ends it: the URL no longer opens, also when the thread is published again.
  async unpublish(rootId: number): Promise<boolean> {
    const row = await this.db.prepare("DELETE FROM verse_publications WHERE root_id = ? RETURNING root_id").bind(rootId).first();
    return row !== null;
  }

  // What anyone with the token may read, or null.
  async read(token: string): Promise<PublicThread | null> {
    const found = await this.db
      .prepare("SELECT root_id AS rootId, title FROM verse_publications WHERE token = ?")
      .bind(token)
      .first<{ rootId: number; title: string }>();
    if (!found) return null;
    const [thread, decided] = await Promise.all([this.threadOf(found.rootId), this.decisions(found.rootId)]);
    const posts = (thread ?? []).filter((post) => decided.has(post.id)).map((post) => (decided.get(post.id) ? post : null));
    return { title: found.title, posts };
  }

  // Of these threads, those that are public, by the id of the first post.
  async among(rootIds: number[]): Promise<Map<number, PublicationState>> {
    const { results } = await this.db
      .prepare(
        `SELECT root_id AS rootId, ${PUBLICATION},
           (SELECT COUNT(*) FROM verse_posts p WHERE (p.id = v.root_id OR p.root_id = v.root_id) AND p.deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM verse_published_posts d WHERE d.post_id = p.id)) AS undecided
         FROM verse_publications v WHERE root_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(rootIds))
      .all<PublicationState & { rootId: number }>();
    return new Map(results.map(({ rootId, ...state }) => [rootId, state]));
  }

  // The first post may be deleted while the replies stay.
  private async threadOf(rootId: number): Promise<Post[] | null> {
    const [thread] = await this.board.threads([rootId], OWNER);
    return thread?.[0]?.id === rootId ? thread : null;
  }

  private async decisions(rootId: number): Promise<Map<number, boolean>> {
    const { results } = await this.db
      .prepare("SELECT post_id AS id, shown FROM verse_published_posts WHERE root_id = ?")
      .bind(rootId)
      .all<{ id: number; shown: 0 | 1 }>();
    return new Map(results.map(({ id, shown }) => [id, shown === 1]));
  }
}

// 128 random bits.
function newToken(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
