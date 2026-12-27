// The working folder of a job that makes a skill, in D1 (build_files). The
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

export class Workspace {
  constructor(
    private readonly db: D1Database,
    private readonly skillCodingJobId: string,
    private readonly now: () => number = Date.now,
  ) {}

  async list(): Promise<FileEntry[]> {
    const { results } = await this.db
      .prepare("SELECT path, length(content) AS size FROM build_files WHERE job_id = ? ORDER BY path")
      .bind(this.skillCodingJobId)
      .all<FileEntry>();
    return results;
  }

  // The file, or null when there is none.
  async read(path: string): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT content FROM build_files WHERE job_id = ? AND path = ?")
      .bind(this.skillCodingJobId, path)
      .first<{ content: string }>();
    return row?.content ?? null;
  }

  // Writes the whole file. Writing the same again gives the same folder, as a
  // step of the job may run again.
  async write(path: string, content: string): Promise<void> {
    if (!PATH.test(path)) {
      throw new FileError(`${path} is not a path you can write: use skill.rb, notes.md, scenarios/<name>.json or data/<name>.txt|json|csv`);
    }
    if (content.length > MAX_FILE) throw new FileError(`${path} is longer than ${MAX_FILE} characters`);
    const others = (await this.list()).filter((f) => f.path !== path).reduce((sum, f) => sum + f.size, 0);
    if (others + content.length > MAX_FILES) throw new FileError(`the files would be longer than ${MAX_FILES} characters in all`);
    await this.db
      .prepare(
        `INSERT INTO build_files (job_id, path, content, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (job_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
      )
      .bind(this.skillCodingJobId, path, content, this.now())
      .run();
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
}
