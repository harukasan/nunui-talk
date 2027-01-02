import type { KeptPage, NuiWiki, WikiChanges, WikiRead } from "./nui-wiki";
import {
  isDay,
  isIn,
  linesWithoutSource,
  linksIn,
  MAX_BODY,
  MAX_NAMES,
  MAX_SUMMARY,
  MAX_TITLE,
  scheduleDirectory,
  sourcesIn,
  tidied,
  topOf,
  type WikiKind,
  type WikiPage,
  type WikiPageInfo,
  wrongPlace,
} from "./page";

// A change of a page that the rules of the Wiki do not allow. Told to the LLM.
export class WikiError extends Error {}

const SCHEDULE_STAYS = "スケジュールは、日付の年のディレクトリに置くと決まっていて、移せません。";

type DraftPage = WikiPage & { kept: KeptPage | null; touched: boolean };

// What one pass over the Wiki writes: the changes stay here until the pass is
// over, and reach D1 all at once, if they keep the rules. A pass writes pages of
// some kinds, and does not see the others.
export class WikiDraft {
  // The pages that were read or written, by title.
  private readonly pages = new Map<string, DraftPage>();
  private readonly deleted: KeptPage[] = [];
  private readonly listed: (WikiPageInfo & { id: number })[];
  // The directories that kept pages went to, by their ids.
  private readonly moved = new Map<number, string>();
  // What a page may name as its source: what the pass was shown.
  private readonly sources = new Set<string>();

  private constructor(
    private readonly wiki: NuiWiki,
    readonly kinds: readonly WikiKind[],
    listed: (WikiPageInfo & { id: number })[],
  ) {
    this.listed = listed;
  }

  static async open(wiki: NuiWiki, kinds: readonly WikiKind[]): Promise<WikiDraft> {
    return new WikiDraft(wiki, kinds, await wiki.list(kinds));
  }

  // Lets the pages name the sources that are in a text.
  show(text: string): void {
    for (const source of sourcesIn(text)) this.sources.add(source);
  }

  // The pages as they are now, the kept ones first.
  list(): WikiPageInfo[] {
    const gone = new Set(this.deleted.map(({ title }) => title));
    const mine = [...this.pages.values()];
    const before = new Set(mine.map(({ kept }) => kept?.title));
    const kept = this.listed.filter(({ title }) => !gone.has(title) && !before.has(title));
    return [...kept.map((page) => ({ ...page, directory: this.moved.get(page.id) ?? page.directory })), ...mine];
  }

  // The page of a title or of another name.
  async find(title: string): Promise<WikiPage | null> {
    return this.page(title);
  }

  private async page(title: string): Promise<DraftPage | null> {
    const mine = [...this.pages.values()];
    const titled = this.pages.get(title);
    if (titled) return titled;
    const found = await this.wiki.find(title);
    // One that this pass took away, or gave another title, is not there any more.
    const gone = this.deleted.some(({ id }) => id === found?.id) || mine.some(({ kept }) => kept && kept.id === found?.id);
    const kept = found && !gone && this.kinds.includes(found.kind) ? found : null;
    // A title goes before the other names, also of the pages read already.
    const named = kept?.title === title ? undefined : mine.find(({ names }) => names.includes(title));
    if (named) return named;
    if (!kept) return null;
    this.show(kept.body);
    const { kind, summary, names, body } = kept;
    const directory = this.moved.get(kept.id) ?? kept.directory;
    const page: DraftPage = { kind, directory, title: kept.title, summary, names, body, kept, touched: false };
    this.pages.set(page.title, page);
    return page;
  }

  private async existing(title: string): Promise<DraftPage> {
    const page = await this.page(title);
    if (!page) throw new WikiError(`「${title}」というページはありません。`);
    return page;
  }

  // The kind is that of the pass, and of the talks a title that is a day makes it
  // one of the schedule.
  async create(page: Omit<WikiPage, "kind">): Promise<void> {
    await this.checkTitle(page.title);
    const kind = this.kindOf(page.title);
    const directory = kind === "schedule" ? scheduleDirectory(page.title) : page.directory;
    if (kind !== "schedule") this.checkPlace(directory);
    const made = { ...page, kind, directory, kept: null, touched: true };
    this.check(made);
    this.pages.set(page.title, made);
  }

  // Puts `now` in place of `old`, which is in one place of the page, or at its end
  // when `old` is empty.
  async edit(title: string, old: string, now: string): Promise<void> {
    const page = await this.existing(title);
    const count = old === "" ? 1 : page.body.split(old).length - 1;
    if (count !== 1) throw new WikiError(count === 0 ? "old が、ページにありません。" : `old が、ページに${count}か所あります。1か所だけに合うように、前後も入れてください。`);
    const body = old === "" ? `${page.body.trimEnd()}\n${now}` : page.body.replace(old, () => now);
    this.check({ ...page, body });
    Object.assign(page, { body, touched: true });
  }

  // Puts a page in a directory, which is there from then on.
  async move(title: string, directory: string): Promise<void> {
    const page = await this.existing(title);
    if (page.kind === "schedule") throw new WikiError(SCHEDULE_STAYS);
    this.checkPlace(directory);
    page.directory = directory;
    if (page.kept) this.moved.set(page.kept.id, directory);
  }

  // Gives a directory another name or place, with all that is in it. Where there is
  // one already, they become one.
  moveDirectory(from: string, to: string): number {
    const inside = this.list().filter(({ directory }) => isIn(directory, from));
    if (inside.length === 0) throw new WikiError(`「${from}」というディレクトリはありません。`);
    if (inside.some(({ kind }) => kind === "schedule")) throw new WikiError(SCHEDULE_STAYS);
    const placeOf = (directory: string) => `${to}${directory.slice(from.length)}`;
    for (const { directory } of inside) this.checkPlace(placeOf(directory));
    for (const page of this.pages.values()) if (isIn(page.directory, from)) page.directory = placeOf(page.directory);
    for (const { id, directory } of this.listed) {
      const now = this.moved.get(id) ?? directory;
      if (isIn(now, from)) this.moved.set(id, placeOf(now));
    }
    return inside.length;
  }

  async describe(title: string, info: { title: string; summary: string; names: string[] }): Promise<void> {
    const page = await this.existing(title);
    if (info.title !== page.title) {
      if (page.kind === "schedule" || isDay(info.title)) throw new WikiError("スケジュールの題名は変えられません。ほかのページの題名は、日付にできません。");
      await this.checkTitle(info.title, page);
    }
    // The links to it by the title before still lead here.
    const names = [...new Set([...info.names, page.title])].filter((name) => name !== info.title);
    this.check({ ...page, ...info, names });
    this.pages.delete(page.title);
    Object.assign(page, info, { names, touched: true });
    this.pages.set(page.title, page);
  }

  // Takes a page away, whose text was moved to another: its names now lead there.
  async merge(from: string, into: string): Promise<void> {
    const [gone, page] = [await this.existing(from), await this.existing(into)];
    if (gone === page) throw new WikiError("同じページです。");
    if (gone.kind === "schedule" || page.kind === "schedule") throw new WikiError("スケジュールは、ほかのページとまとめられません。");
    const names = [...new Set([...page.names, gone.title, ...gone.names])].filter((name) => name !== page.title);
    this.check({ ...page, names });
    Object.assign(page, { names, touched: true });
    this.pages.delete(gone.title);
    if (gone.kept) this.deleted.push(gone.kept);
  }

  private kindOf(title: string): WikiKind {
    if (!this.kinds.includes("schedule")) return this.kinds[0];
    return isDay(title) ? "schedule" : "topic";
  }

  private async checkTitle(title: string, itself?: DraftPage): Promise<void> {
    const same = await this.page(title);
    if (same && same !== itself) throw new WikiError(`「${title}」は、もう「${same.title}」のページにあります。`);
    // A page of a kind that this pass does not see.
    const kept = await this.wiki.find(title);
    if (kept?.title === title && !this.kinds.includes(kept.kind)) throw new WikiError(`「${title}」という題名は使えません。別の題名にしてください。`);
  }

  private checkPlace(directory: string): void {
    const kind = this.kinds.includes("research") ? "research" : "topic";
    const wrong = wrongPlace(directory, kind, this.listed.filter((page) => page.kind !== "schedule").map((page) => topOf(page.directory)));
    if (wrong) throw new WikiError(wrong);
  }

  private check({ title, summary, names, body }: WikiPage): void {
    const problems: string[] = [];
    const line = (what: string, text: string, max: number) => {
      if (text.trim() === "" || /[\n[\]]/.test(text) || text.length > max) problems.push(`${what}は、改行と[]のない${max}文字までの1行にします。`);
    };
    line("題名", title, MAX_TITLE);
    line("説明", summary, MAX_SUMMARY);
    for (const name of names) line("別の呼び名", name, MAX_TITLE);
    if (names.length > MAX_NAMES) problems.push(`別の呼び名は、${MAX_NAMES}個までです。`);
    if (body.length > MAX_BODY) problems.push(`本文が${body.length}文字あります。${MAX_BODY}文字までなので、ページを分けてください。`);
    const bare = linesWithoutSource(body);
    if (bare.length > 0) problems.push(`出典のない行があります。\n${bare.join("\n")}`);
    const unknown = [...sourcesIn(body)].filter((source) => !this.sources.has(source));
    if (unknown.length > 0) problems.push(`渡していない出典があります: ${unknown.join("、")}`);
    if (problems.length > 0) throw new WikiError(problems.join("\n"));
  }

  // What is still wrong with the pages as a whole. `days` are the ones that need a
  // page in the schedule.
  async problems(days: string[]): Promise<string[]> {
    const problems: string[] = [];
    const touched = [...this.pages.values()].filter((page) => page.touched);
    for (const { title, body } of touched) {
      for (const link of linksIn(body)) {
        if (!(await this.page(link))) problems.push(`「${title}」の[[${link}]]は、どのページの題名でも別の呼び名でもありません。`);
      }
    }
    for (const day of days) if (!(await this.page(day))) problems.push(`${day}のスケジュールがありません。`);
    const before = [...touched.flatMap(({ kept }) => (kept ? [kept] : [])), ...this.deleted];
    // The pages that this pass did not write still link by the names before. The
    // links of the ones it wrote are looked at above.
    const dropped: string[] = [];
    for (const name of new Set(before.flatMap(({ title, names }) => [title, ...names]))) if (!(await this.page(name))) dropped.push(name);
    const mine = new Set(before.map(({ id }) => id));
    for (const { id, title, name } of await this.wiki.linkingTo(dropped)) {
      if (!mine.has(id)) problems.push(`「${name}」という呼び名をなくすと、「${title}」のリンクが切れます。呼び名を戻すか、リンクを直してください。`);
    }
    const now = new Set(touched.flatMap(({ body }) => [...sourcesIn(body)]));
    const lost = [...new Set(before.flatMap(({ body }) => [...sourcesIn(body)]))].filter((source) => !now.has(source));
    if (lost.length > 0) problems.push(`前のページにあった出典が、なくなっています。消した内容を戻してください: ${lost.join("、")}`);
    return problems;
  }

  async save(read: WikiRead, now: number): Promise<void> {
    await this.wiki.save(this.changes(), read, now);
  }

  private changes(): WikiChanges {
    const touched = [...this.pages.values()].filter((page) => page.touched).map((page) => ({ ...page, body: tidied(page.body) }));
    return {
      created: touched.filter(({ kept }) => kept === null),
      changed: touched.flatMap(({ kept, directory, title, summary, names, body }) => (kept ? [{ ...kept, directory, title, summary, names, body }] : [])),
      // Also of the pages above, which are there already.
      moved: [...this.moved].map(([id, directory]) => ({ id, directory })),
      deleted: this.deleted,
    };
  }
}
