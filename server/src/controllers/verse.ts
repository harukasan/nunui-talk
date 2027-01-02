import { waitUntil } from "cloudflare:workers";
import { z } from "zod";
import page from "../views/verse.html";
import badges from "../views/verse-badges.html";
import style from "../views/verse-style.html";
import { json } from "../http";
import { MAX_POST, VerseBoard } from "../models/verse/board";
import { ownerCalls } from "../models/verse/members";
import { VersePublications } from "../models/verse/publications";
import { answerOwner } from "../nunui-on-verse";
import { timelineJson } from "../views/verse";
import { DashboardController } from "./controller";

// The page of nunui-verse, where the owner reads and writes.

const PostId = z.number().int().positive();
const Write = z.object({
  body: z
    .string()
    .trim()
    .min(1)
    .refine((body) => [...body].length <= MAX_POST),
  replyTo: PostId.nullable(),
});
const Read = z.object({ ids: z.array(PostId).max(1000) });
const Delete = z.object({ id: PostId });

// What the page says in the header x-nui-dashboard.
const PAGE = "verse";

// Only the owner gets through Cloudflare Access.
const ME = "haruka";

export class VerseController extends DashboardController {
  index(): Response {
    return this.html(page.replace("<!-- style -->", style).replace("<!-- badges -->", badges));
  }

  async timeline(): Promise<Response> {
    const timeline = await this.board.timeline(ME, this.before());
    const published = await new VersePublications(this.env.DB).among(timeline.threads.map(([first]) => first.id));
    return json(timelineJson(timeline, published));
  }

  // Tells the page whether there is a newer post.
  async latest(): Promise<Response> {
    return json({ latest: await this.board.latest() });
  }

  async write(): Promise<Response> {
    this.requirePage(PAGE);
    const { body, replyTo } = await this.body(Write);
    const id = await this.board.write(ME, body, replyTo);
    if (id === null) this.fail(404, "返信する投稿が見つかりませんでした。消されたのかもしれません。");
    // The nui lives in this Worker, so it need not wait for the hour.
    if (ownerCalls({ author: ME, body }, "nunui")) waitUntil(answerOwner(this.env));
    return json({ id });
  }

  async markRead(): Promise<Response> {
    this.requirePage(PAGE);
    const { ids } = await this.body(Read);
    await this.board.markRead(ME, ids);
    return json({ read: true });
  }

  // Deletes a post of anyone for good.
  async delete(): Promise<Response> {
    this.requirePage(PAGE);
    const { id } = await this.body(Delete);
    if (!(await this.board.delete(id))) this.fail(404, "no such post");
    return json({ deleted: true });
  }

  private get board(): VerseBoard {
    return new VerseBoard(this.env.DB);
  }
}
