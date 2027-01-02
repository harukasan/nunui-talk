import { json } from "../http";
import { type KeptPage, NuiWiki, nuisWithWiki } from "../models/wiki/nui-wiki";
import { WikiRecords } from "../models/wiki/records";
import { markdownHtml } from "../views/markdown";
import { changedLines, wikiHtml } from "../views/wiki";
import wikiPage from "../views/wiki.html";
import { DashboardController } from "./controller";

// The Wiki page of the dashboard, where the owner reads what the nui remembers.
// Each action but index takes ?nui=, "" for one without a client certificate.
export class WikiController extends DashboardController {
  index(): Response {
    return this.html(wikiPage);
  }

  // The nuis that have a Wiki, and the pages of one. ?q= is a word in them.
  async pages(): Promise<Response> {
    const [nuis, pages] = await Promise.all([nuisWithWiki(this.env.DB), this.wiki().search((this.query("q") ?? "").trim())]);
    return json({ nuis, pages });
  }

  // The page with the title, or the other name, in ?title=.
  async page(): Promise<Response> {
    const wiki = this.wiki();
    const page = await this.titled(wiki);
    const { id, kind, directory, title, summary, names, body } = page;
    const [versions, links] = await Promise.all([wiki.versions(id), wiki.linkingTo([title, ...names])]);
    const linkedFrom = [...new Set(links.filter((link) => link.id !== id).map((link) => link.title))];
    return json({ kind, directory, title, summary, names, html: wikiHtml(body), versions, linkedFrom });
  }

  // What the version ?number= of a page changed from the one before.
  async version(): Promise<Response> {
    const wiki = this.wiki();
    const page = await this.titled(wiki);
    const number = this.number();
    const [body, before] = await Promise.all([wiki.bodyOf(page.id, number), wiki.bodyOf(page.id, number - 1)]);
    return json(changedLines(before ?? "", this.found(body, "no such version")));
  }

  // The talk that the pages name by ?number=.
  async talk(): Promise<Response> {
    return json(this.found(await this.records().talk(this.number()), "no such talk"));
  }

  // The notes of a skill, in the same way.
  async notes(): Promise<Response> {
    const { notes, ...job } = this.found(await this.records().notes(this.number()), "no such notes");
    return json({ ...job, html: markdownHtml(notes) });
  }

  private nui(): string | null {
    return this.query("nui") || null;
  }

  private wiki(): NuiWiki {
    return new NuiWiki(this.env.DB, this.nui());
  }

  private records(): WikiRecords {
    return new WikiRecords(this.env.DB, this.nui());
  }

  private async titled(wiki: NuiWiki): Promise<KeptPage> {
    return this.found(await wiki.find(this.query("title") ?? ""), "no such page");
  }

  private number(): number {
    const number = this.query("number") ?? "";
    return /^\d{1,9}$/.test(number) ? Number(number) : this.fail(400, "number must be a number");
  }
}
