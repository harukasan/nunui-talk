// The working folder of a job that makes a skill, in D1 (skill_coding_job_files). The
// one who makes the skill writes the code, its scenarios for the simulator,
// notes and data there, and nothing reaches the nui before it is saved as a skill.

// The code of the skill.
export const SKILL_FILE = "skill.rb";
// The notes, kept as the note of the version.
export const NOTES_FILE = "notes.md";
// The most bytes (UTF-8) of one file, and of all the files of a job. Bytes,
// as D1 gives them (length(CAST(content AS BLOB))), so that a file is the
// same size before and after it is kept.
export const MAX_FILE = 64 * 1024;
export const MAX_FILES = 256 * 1024;

const encoder = new TextEncoder();
export const bytesOf = (text: string) => encoder.encode(text).length;

// The paths that a job may write: the code, its notes, the scenarios and data.
const PATH = /^(skill\.rb|notes\.md|scenarios\/[a-z0-9_-]{1,40}\.json|data\/[a-z0-9_-]{1,40}\.(txt|json|csv))$/;

export class FileError extends Error {}

export interface FileEntry {
  path: string;
  size: number;
}

// The files as the job left them, and the changes of the turn that runs: the
// changes reach D1 with the record of the turn, in one batch (statements), so
// that a turn that runs again after a failure starts from the same files.
export class Workspace {
  // What the turn wrote, by path: null for a file that it deleted.
  private readonly changed = new Map<string, string | null>();
  // The size of each file as the turn sees it, and of all of them: read once,
  // then kept up to date by each change.
  private sizes: Map<string, number> | null = null;
  private total = 0;

  constructor(
    private readonly db: D1Database,
    private readonly skillCodingJobId: string,
    private readonly now: () => number = Date.now,
  ) {}

  // Reads the kept files with their sizes in bytes, by path.
  static listStatement(db: D1Database, skillCodingJobId: string): D1PreparedStatement {
    return db
      .prepare("SELECT path, length(CAST(content AS BLOB)) AS size FROM skill_coding_job_files WHERE skill_coding_job_id = ? ORDER BY path")
      .bind(skillCodingJobId);
  }

  // For the batch that queues a job, after the statement that writes it: puts
  // the active version of the skill that the job makes again into the folder,
  // with its note. Does nothing for a job that makes a new skill, nor when the
  // batch runs again.
  static remakeStatements(db: D1Database, skillCodingJobId: string, at: number): D1PreparedStatement[] {
    return [
      [SKILL_FILE, "source"],
      [NOTES_FILE, "note"],
    ].map(([path, column]) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO skill_coding_job_files (skill_coding_job_id, path, content, updated_at)
           SELECT j.id, ?1, v.${column}, ?2 FROM skill_coding_jobs j
           JOIN skills s ON s.id = j.skill_id JOIN skill_versions v ON v.skill_id = s.id AND v.number = s.active_version
           WHERE j.id = ?3 AND j.kind = 'repair' AND v.${column} IS NOT NULL`,
        )
        .bind(path, at, skillCodingJobId),
    );
  }

  // The files as the turn sees them, with their sizes in bytes, by path.
  async list(): Promise<FileEntry[]> {
    const sizes = await this.sizesOf();
    return [...sizes].map(([path, size]) => ({ path, size })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  private async sizesOf(): Promise<Map<string, number>> {
    if (this.sizes === null) {
      const { results } = await Workspace.listStatement(this.db, this.skillCodingJobId).all<FileEntry>();
      this.sizes = new Map(results.map((f) => [f.path, f.size]));
      this.total = results.reduce((sum, f) => sum + f.size, 0);
    }
    return this.sizes;
  }

  // The file, or null when there is none.
  async read(path: string): Promise<string | null> {
    const changed = this.changed.get(path);
    if (changed !== undefined) return changed;
    const row = await this.db
      .prepare("SELECT content FROM skill_coding_job_files WHERE skill_coding_job_id = ? AND path = ?")
      .bind(this.skillCodingJobId, path)
      .first<{ content: string }>();
    return row?.content ?? null;
  }

  // Writes the whole file.
  async write(path: string, content: string): Promise<void> {
    if (!PATH.test(path)) {
      throw new FileError(`${path} is not a path you can write: use skill.rb, notes.md, scenarios/<name>.json or data/<name>.txt|json|csv`);
    }
    const size = bytesOf(content);
    if (size > MAX_FILE) throw new FileError(`${path} is longer than ${MAX_FILE} bytes (UTF-8)`);
    const sizes = await this.sizesOf();
    const total = this.total - (sizes.get(path) ?? 0) + size;
    if (total > MAX_FILES) throw new FileError(`the files would be longer than ${MAX_FILES} bytes (UTF-8) in all`);
    sizes.set(path, size);
    this.total = total;
    this.changed.set(path, content);
  }

  // Deletes a file, such as a scenario that is no longer needed.
  async delete(path: string): Promise<void> {
    if ((await this.read(path)) === null) throw new FileError(`${path} does not exist`);
    const sizes = await this.sizesOf();
    this.total -= sizes.get(path) ?? 0;
    sizes.delete(path);
    this.changed.set(path, null);
  }

  // Replaces the one place where old is with new.
  async patch(path: string, old: string, replacement: string): Promise<void> {
    const content = await this.read(path);
    if (content === null) throw new FileError(`${path} does not exist`);
    const at = content.indexOf(old);
    if (old === "" || at < 0) throw new FileError(`the text to replace is not in ${path}`);
    if (content.indexOf(old, at + 1) >= 0) throw new FileError(`the text to replace is in ${path} more than once: give more of it`);
    await this.write(path, content.slice(0, at) + replacement + content.slice(at + old.length));
  }

  // The statements that keep the changes, for the batch of the turn.
  statements(): D1PreparedStatement[] {
    const at = this.now();
    return [...this.changed].map(([path, content]) =>
      content === null
        ? this.db.prepare("DELETE FROM skill_coding_job_files WHERE skill_coding_job_id = ? AND path = ?").bind(this.skillCodingJobId, path)
        : this.db
            .prepare(
              `INSERT INTO skill_coding_job_files (skill_coding_job_id, path, content, updated_at) VALUES (?, ?, ?, ?)
               ON CONFLICT (skill_coding_job_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
            )
            .bind(this.skillCodingJobId, path, content, at),
    );
  }

  // Keeps the changes by themselves, outside a turn.
  async save(): Promise<void> {
    const statements = this.statements();
    if (statements.length > 0) await this.db.batch(statements);
    this.changed.clear();
  }
}
