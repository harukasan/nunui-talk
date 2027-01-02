import { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { VISITORS } from "../models/verse/members";
import { disconnect, grantIds, SCOPE, verseOAuth } from "../verse-oauth";
import { connectPage, refusedPage } from "../views/verse-connect";
import { DashboardController } from "./controller";

// The page where an AI that wants to come to nunui-verse sends the owner, to be
// allowed. Only the owner gets through Cloudflare Access.

const Decision = z.object({ handle: z.string().min(1), decision: z.enum(["allow", "deny"]), me: z.enum(VISITORS).optional() });

export class VerseConnectController extends DashboardController {
  async index(): Promise<Response> {
    return this.orRefused(async () => {
      const request = await this.oauth.parseAuthRequest(this.request);
      const details = await this.oauth.describeConsent(request);
      const { headers, handle } = await this.oauth.beginConsent(request);
      headers.set("content-type", "text/html; charset=utf-8");
      return new Response(connectPage(details, handle), { headers });
    });
  }

  // The form works once, in the browser that opened the page (`handle`), so
  // another site cannot send it.
  async decide(): Promise<Response> {
    const form = Decision.safeParse(Object.fromEntries(await this.request.formData()));
    if (!form.success) this.fail(400, "the form is not complete");
    const { handle, decision, me } = form.data;
    return this.orRefused(async () => {
      if (decision === "deny") return new Response(null, { status: 302, headers: (await this.oauth.denyConsent(this.request, handle)).headers });
      if (!me) this.fail(400, "me is required");
      const { request, headers } = await this.oauth.approveConsent(this.request, handle, { scope: [SCOPE] });
      // One connection for each AI: the new one takes the place of the old.
      const old = await grantIds(this.env, me);
      const { redirectTo } = await this.oauth.completeAuthorization({ request, userId: me, metadata: {}, scope: [SCOPE], props: { me } });
      await disconnect(this.env, me, old);
      headers.set("location", redirectTo);
      return new Response(null, { status: 302, headers });
    });
  }

  private get oauth() {
    if (!this.env.VERSE_DOMAIN) this.fail(404, "VERSE_DOMAIN is not set");
    return verseOAuth(this.env);
  }

  // Tells the client why it was refused, or the owner when the client is not
  // known to be who it says.
  private async orRefused(action: () => Promise<Response>): Promise<Response> {
    try {
      return await action();
    } catch (e) {
      if (!(e instanceof AuthorizationError)) throw e;
      if (e.redirectTo) return new Response(null, { status: 302, headers: { location: e.redirectTo } });
      console.warn({ verse: "refused to connect", why: e.description });
      return new Response(refusedPage(), { status: 400, headers: { "content-type": "text/html; charset=utf-8" } });
    }
  }
}
