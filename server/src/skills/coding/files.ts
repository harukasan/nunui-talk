// The working folder of a job that makes a skill, in D1 (skill_coding_job_files). The
// one who makes the skill writes the code, its scenarios for the simulator,
// notes and data there, and nothing reaches the nui before it is saved as a skill.

// The code of the skill.
export const SKILL_FILE = "skill.rb";
// The most characters of one file, and of all the files of a job.
export const MAX_FILE = 64 * 1024;
export const MAX_FILES = 256 * 1024;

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
  // What the turn wrote, by path.
  private readonly changed = new Map<string, string>();

  constructor(
    private readonly db: D1Database,
    private readonly skillCodingJobId: string,
    private readonly now: () => number = Date.now,
  ) {}

  async list(): Promise<FileEntry[]> {
    const { results } = await this.db
      .prepare("SELECT path, length(content) AS size FROM skill_coding_job_files WHERE skill_coding_job_id = ? ORDER BY path")
      .bind(this.skillCodingJobId)
      .all<FileEntry>();
    const sizes = new Map(results.map((f) => [f.path, f.size]));
    for (const [path, content] of this.changed) sizes.set(path, content.length);
    return [...sizes].map(([path, size]) => ({ path, size })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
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
    if (content.length > MAX_FILE) throw new FileError(`${path} is longer than ${MAX_FILE} characters`);
    const others = (await this.list()).filter((f) => f.path !== path).reduce((sum, f) => sum + f.size, 0);
    if (others + content.length > MAX_FILES) throw new FileError(`the files would be longer than ${MAX_FILES} characters in all`);
    this.changed.set(path, content);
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
      this.db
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
