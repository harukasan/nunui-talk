import { z } from "zod";
import { json } from "../http";
import { MAX_TITLE, VersePublications } from "../models/verse/publications";
import { reviewJson } from "../views/verse";
import badges from "../views/verse-badges.html";
import page from "../views/verse-publish.html";
import style from "../views/verse-style.html";
import { DashboardController } from "./controller";
import { publicUrl } from "./verse-public";

// The page where the owner decides which posts of a thread anyone may read.

const PostId = z.number().int().positive();
const Ids = z.array(PostId).max(1000);
const Publish = z.object({
  id: PostId,
  title: z
    .string()
    .trim()
    .min(1)
    .refine((title) => [...title].length <= MAX_TITLE),
  shown: Ids.min(1),
  left: Ids,
});
const Unpublish = z.object({ id: PostId });

const GONE = "投稿が見つかりませんでした。消されたのかもしれません。";

export class VersePublishController extends DashboardController {
  index(): Response {
    return this.html(page.replace("<!-- style -->", style).replace("<!-- badges -->", badges));
  }

  async thread(): Promise<Response> {
    const id = this.query("id") ?? "";
    if (!/^\d{1,15}$/.test(id)) this.fail(400, "id must be a post id");
    const review = this.found(await this.publications.review(Number(id)), GONE);
    const url = review.publication && publicUrl(this.env, review.publication.token);
    return json({ ...reviewJson(review), url, ready: Boolean(this.env.VERSE_PUBLIC_DOMAIN) });
  }

  async publish(): Promise<Response> {
    this.requirePage("verse");
    const { id, title, shown, left } = await this.body(Publish);
    if (!this.env.VERSE_PUBLIC_DOMAIN) this.fail(404, "公開ページのホスト名（VERSE_PUBLIC_DOMAIN）が設定されていません。");
    if (!(await this.publications.publish(id, title, shown, left))) this.fail(404, GONE);
    return json({ published: true });
  }

  async unpublish(): Promise<Response> {
    this.requirePage("verse");
    const { id } = await this.body(Unpublish);
    await this.publications.unpublish(id);
    return json({ published: false });
  }

  private get publications(): VersePublications {
    return new VersePublications(this.env.DB);
  }
}
