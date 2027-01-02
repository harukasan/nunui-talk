import { numbersIn, type WikiKind, type WikiPage, type WikiPageInfo } from "./page";

// The Wiki of a nui in D1.

// The nuis that have pages, "" for one without a client certificate.
export async function nuisWithWiki(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare("SELECT DISTINCT nui_id FROM wiki_pages ORDER BY nui_id").all<{ nui_id: string }>();
  return results.map(({ nui_id }) => nui_id);
}

// A page as it is kept: `number` is its version.
export interface KeptPage extends WikiPage {
  id: number;
  number: number;
}

// What a pass over the Wiki changed.
export interface WikiChanges {
  created: WikiPage[];
  changed: KeptPage[];
  // The pages that only went to another directory, which makes no new version.
  moved: { id: number; directory: string }[];
  deleted: KeptPage[];
}

// What the pages were written from: the numbers of the episodes and of the jobs.
export interface WikiRead {
  episodes?: number[];
  codingJobs?: number[];
  // The pages that were tidied, and the version that was read of each.
  tidied?: { id: number; number: number }[];
}

// A page for the owner to read.
export type ListedPage = WikiPageInfo & { updatedAt: number };
export interface PageVersion {
  number: number;
  writtenBy: "nui" | "owner";
  createdAt: number;
}

type InfoRow = { id: number; kind: WikiKind; directory: string; title: string; summary: string; names: string };

const NAMES = "(SELECT json_group_array(name) FROM wiki_page_names WHERE page_id = p.id)";

const NEWEST = "(SELECT MAX(number) FROM wiki_page_versions WHERE page_id = p.id)";

export class NuiWiki {
  // "" for a nui without a client certificate, as in skills.
  private readonly nuiId: string;

  constructor(
    readonly db: D1Database,
    nuiId: string | null,
  ) {
    this.nuiId = nuiId ?? "";
  }

  // The pages of the kinds, by their directories.
  async list(kinds: readonly WikiKind[]): Promise<(WikiPageInfo & { id: number })[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.id, p.kind, p.directory, p.title, p.summary, ${NAMES} AS names FROM wiki_pages AS p
         WHERE p.nui_id = ? AND p.kind IN (SELECT value FROM json_each(?)) ORDER BY p.directory, p.title`,
      )
      .bind(this.nuiId, JSON.stringify(kinds))
      .all<InfoRow>();
    return results.map((row) => ({ ...row, names: JSON.parse(row.names) as string[] }));
  }

  // The pages for the owner, by title. With words, only the ones that have them.
  async search(words: string): Promise<ListedPage[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.id, p.kind, p.directory, p.title, p.summary, ${NAMES} AS names, p.updated_at AS updatedAt
         FROM wiki_pages AS p JOIN wiki_page_versions AS v ON v.page_id = p.id
         WHERE p.nui_id = ?1 AND v.number = ${NEWEST}
           AND instr(lower(p.directory || '/' || p.title || char(10) || p.summary || char(10) || ${NAMES} || char(10) || v.body), lower(?2)) > 0
         ORDER BY p.title`,
      )
      .bind(this.nuiId, words)
      .all<InfoRow & { updatedAt: number }>();
    return results.map((row) => ({ ...row, names: JSON.parse(row.names) as string[] }));
  }

  // The versions of a page, the newest first.
  async versions(pageId: number): Promise<PageVersion[]> {
    const { results } = await this.db
      .prepare(
        `SELECT v.number, v.written_by AS writtenBy, v.created_at AS createdAt
         FROM wiki_page_versions AS v JOIN wiki_pages AS p ON p.id = v.page_id WHERE p.nui_id = ? AND p.id = ? ORDER BY v.number DESC`,
      )
      .bind(this.nuiId, pageId)
      .all<PageVersion>();
    return results;
  }

  // The text of a page as it was in a version.
  async bodyOf(pageId: number, number: number): Promise<string | null> {
    return this.db
      .prepare(
        "SELECT v.body FROM wiki_page_versions AS v JOIN wiki_pages AS p ON p.id = v.page_id WHERE p.nui_id = ? AND p.id = ? AND v.number = ?",
      )
      .bind(this.nuiId, pageId, number)
      .first<string>("body");
  }

  // The page of a title, or else the one that has it as a name.
  async find(title: string): Promise<KeptPage | null> {
    const row = await this.db
      .prepare(
        `SELECT p.id, p.kind, p.directory, p.title, p.summary, ${NAMES} AS names, v.number, v.body
         FROM wiki_pages AS p JOIN wiki_page_versions AS v ON v.page_id = p.id
         WHERE p.nui_id = ?1 AND (p.title = ?2 OR EXISTS (SELECT 1 FROM wiki_page_names WHERE page_id = p.id AND name = ?2))
         ORDER BY p.title = ?2 DESC, p.id, v.number DESC LIMIT 1`,
      )
      .bind(this.nuiId, title)
      .first<InfoRow & { number: number; body: string }>();
    return row && { ...row, names: JSON.parse(row.names) as string[] };
  }

  // The pages that link to one of the titles or other names, and by which.
  async linkingTo(names: string[]): Promise<{ id: number; title: string; name: string }[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.id, p.title, q.value AS name FROM wiki_pages AS p JOIN wiki_page_versions AS v ON v.page_id = p.id
         JOIN json_each(?2) AS q ON instr(v.body, '[[' || q.value || ']]') > 0
         WHERE p.nui_id = ?1 AND v.number = ${NEWEST} ORDER BY p.title, q.value`,
      )
      .bind(this.nuiId, JSON.stringify(names))
      .all<{ id: number; title: string; name: string }>();
    return results;
  }

  // The topics that were written from talks and not tidied since, the oldest first.
  async untidied(): Promise<Pick<KeptPage, "id" | "number" | "title" | "body">[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.id, v.number, p.title, v.body FROM wiki_pages AS p JOIN wiki_page_versions AS v ON v.page_id = p.id
         WHERE p.nui_id = ? AND p.kind = 'topic' AND p.tidied_at IS NULL
           AND v.number = ${NEWEST} ORDER BY p.id`,
      )
      .bind(this.nuiId)
      .all<Pick<KeptPage, "id" | "number" | "title" | "body">>();
    return results;
  }

  // Keeps what a pass changed and what it read, all or nothing. It fails when a
  // page was changed by another in the meantime.
  async save({ created, changed, moved, deleted }: WikiChanges, read: WikiRead, now: number): Promise<void> {
    const { db, nuiId } = this;
    const fromTalks = read.episodes ? 1 : 0;
    const pages = [...created.map((page) => ({ ...page, number: 0 })), ...changed];
    await db.batch([
      // Takes the next number of a page before it goes, which fails like that of a
      // changed page when another wrote to it.
      ...deleted.map(({ id, number }) =>
        db.prepare("INSERT INTO wiki_page_versions (page_id, number, body, written_by, created_at) VALUES (?, ?, '', 'nui', ?)").bind(id, number + 1, now),
      ),
      db
        .prepare("DELETE FROM wiki_pages WHERE nui_id = ? AND id IN (SELECT value FROM json_each(?))")
        .bind(nuiId, JSON.stringify(deleted.map(({ id }) => id))),
      ...changed.map(({ id, directory, title, summary }) =>
        db
          .prepare("UPDATE wiki_pages SET directory = ?, title = ?, summary = ?, updated_at = ?, tidied_at = CASE WHEN ? THEN NULL ELSE tidied_at END WHERE id = ?")
          .bind(directory, title, summary, now, fromTalks, id),
      ),
      db
        .prepare("UPDATE wiki_pages SET directory = m.value ->> 'directory' FROM json_each(?2) AS m WHERE wiki_pages.nui_id = ?1 AND wiki_pages.id = m.value ->> 'id'")
        .bind(nuiId, JSON.stringify(moved)),
      ...created.map(({ kind, directory, title, summary }) =>
        db
          .prepare("INSERT INTO wiki_pages (nui_id, kind, directory, title, summary, created_at, updated_at, tidied_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7)")
          .bind(nuiId, kind, directory, title, summary, now, fromTalks ? null : now),
      ),
      // Before the new versions of this pass. A page that another wrote to since it
      // was read still waits.
      db
        .prepare(
          `UPDATE wiki_pages AS p SET tidied_at = ? FROM json_each(?) AS t
           WHERE p.nui_id = ? AND p.id = t.value ->> 'id' AND ${NEWEST} = t.value ->> 'number'`,
        )
        .bind(now, JSON.stringify(read.tidied ?? []), nuiId),
      // By the titles, which the statements above brought up to date.
      ...pages.flatMap((page) => this.textStatements(page, now)),
      db
        .prepare("UPDATE wiki_episodes SET read_at = ? WHERE number IN (SELECT value FROM json_each(?))")
        .bind(now, JSON.stringify(read.episodes ?? [])),
      db
        .prepare("UPDATE wiki_coding_jobs SET read_at = ? WHERE number IN (SELECT value FROM json_each(?))")
        .bind(now, JSON.stringify(read.codingJobs ?? [])),
    ]);
  }

  private textStatements({ title, names, body, number }: WikiPage & { number: number }, now: number): D1PreparedStatement[] {
    const { db, nuiId } = this;
    const PAGE = "(SELECT id FROM wiki_pages WHERE nui_id = ?1 AND title = ?2)";
    return [
      db.prepare(`DELETE FROM wiki_page_names WHERE page_id = ${PAGE}`).bind(nuiId, title),
      db
        .prepare(`INSERT INTO wiki_page_names (page_id, name) SELECT DISTINCT ${PAGE}, value FROM json_each(?3)`)
        .bind(nuiId, title, JSON.stringify(names)),
      db
        .prepare(`INSERT INTO wiki_page_versions (page_id, number, body, written_by, created_at) VALUES (${PAGE}, ?3, ?4, 'nui', ?5)`)
        .bind(nuiId, title, number + 1, body, now),
      // What an older version was written from stays, as that version does.
      db
        .prepare(`INSERT OR IGNORE INTO wiki_page_episodes (page_id, episode_number) SELECT ${PAGE}, value FROM json_each(?3)`)
        .bind(nuiId, title, JSON.stringify(numbersIn(body, "会話"))),
      db
        .prepare(`INSERT OR IGNORE INTO wiki_page_coding_jobs (page_id, coding_job_number) SELECT ${PAGE}, value FROM json_each(?3)`)
        .bind(nuiId, title, JSON.stringify(numbersIn(body, "わざづくり"))),
    ];
  }
}

// Deletes the pages that were written from talks, with every version, for when the
// talks are deleted. What was looked up for the skills stays.
export const deleteTalkPages = (db: D1Database) => db.prepare("DELETE FROM wiki_pages WHERE kind <> 'research'");

