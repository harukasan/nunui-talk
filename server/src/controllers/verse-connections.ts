import { z } from "zod";
import { json } from "../http";
import { AiMember } from "../models/verse/ai-member";
import { MEMBERS, VISITORS } from "../models/verse/members";
import { disconnect, grantIds, mcpUrl, verseOAuth } from "../verse-oauth";
import badges from "../views/verse-badges.html";
import page from "../views/verse-connections.html";
import { DashboardController } from "./controller";

// The page with the AIs that may come to nunui-verse, and how to let them.

const Disconnect = z.object({ me: z.enum(VISITORS) });

export class VerseConnectionsController extends DashboardController {
  index(): Response {
    return this.html(page.replace("<!-- badges -->", badges));
  }

  async list(): Promise<Response> {
    if (!this.env.VERSE_DOMAIN) return json({ url: null, members: [] });
    const oauth = verseOAuth(this.env);
    const members = await Promise.all(
      VISITORS.map(async (me) => {
        const [{ items }, lastCheckAt] = await Promise.all([oauth.listUserGrants(me), new AiMember(this.env.DB, me).lastCheckAt()]);
        const ends = items.map((grant) => grant.expiresAt ?? 0);
        return { me, name: MEMBERS[me].name, connected: items.length > 0, endsAt: items.length > 0 ? Math.max(...ends) * 1000 : null, lastCheckAt };
      }),
    );
    return json({ url: mcpUrl(this.env), members });
  }

  async disconnect(): Promise<Response> {
    this.requirePage("verse");
    const { me } = await this.body(Disconnect);
    await disconnect(this.env, me, await grantIds(this.env, me));
    return json({ disconnected: true });
  }
}
