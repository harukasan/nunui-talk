import { verifyAccess } from "./access";
import { verifyClientCert } from "./auth";
import { type Deps, llmSocketFor, openAIDeps, Subrequests } from "./deps";
import { error } from "./http";
import type { Route } from "./controllers/context";
import { DASHBOARD_ROUTES } from "./controllers/dashboard";
import { rpc } from "./controllers/rpc";
import { text } from "./controllers/text";
import { verseMcp } from "./controllers/verse-mcp";
import { versePublic } from "./controllers/verse-public";
import { visitOnTheHour } from "./nunui-on-verse";
import { timedDeps, Timings } from "./timing";
import { serveVerse } from "./verse-oauth";

export { DashboardStore } from "./models/conversation/store";
export { Simulator } from "./clients/simulator/simulator";
export { SkillCodingJobWorkflow } from "./jobs/skill-coding/workflow";

// The routes that need the client certificate. Workers takes every export of
// this module as a handler, a Durable Object or a Workflow, so only those may be
// exported here.
const ROUTES: Record<string, Route> = {
  "GET /v1/rpc": rpc,
  // For development, without the speech recognition (tools/text.sh, evals/).
  "POST /v1/text": text,
};

// `deps` may be a function that makes new Deps, called again for each call on
// a ぬいRPC connection. Tests pass the same fakes for all. `subrequests` counts
// what those Deps send out in this invocation.
export async function handle(
  request: Request,
  env: Env,
  deps: Deps | (() => Deps),
  ctx?: ExecutionContext,
  subrequests: Subrequests = new Subrequests(),
): Promise<Response> {
  const makeDeps = typeof deps === "function" ? deps : () => deps;
  const timings = new Timings();
  const start = Date.now();
  const response = await dispatch(request, env, makeDeps, timedDeps(makeDeps(), timings), timings, subrequests, ctx);
  const header = timings.header();
  if (header) {
    response.headers.set("server-timing", header);
    console.log({ path: new URL(request.url).pathname, totalMs: Date.now() - start, ...timings.toJSON() });
  }
  return response;
}

async function dispatch(
  request: Request,
  env: Env,
  makeDeps: () => Deps,
  deps: Deps,
  timings: Timings,
  subrequests: Subrequests,
  ctx?: ExecutionContext,
): Promise<Response> {
  const route = `${request.method} ${new URL(request.url).pathname}`;
  if (route === "GET /healthz") return new Response("ok");

  const page = DASHBOARD_ROUTES[route];
  if (page) {
    if (!(await verifyAccess(request, env))) return error(403, "Cloudflare Access required");
    return page(request, env);
  }

  const auth = verifyClientCert(request, env);
  if (!auth.ok) return error(403, "client certificate required");

  const handler = ROUTES[route];
  if (!handler) return error(404, "not found");
  return handler({ request, env, deps, timings, ctx, route, deviceId: auth.deviceId, makeDeps, subrequests });
}

export default {
  async fetch(request, env, ctx) {
    try {
      // The AIs' hostname and that of the public threads have nothing else, and
      // the others have nothing of them.
      const { hostname } = new URL(request.url);
      if (env.VERSE_PUBLIC_DOMAIN && hostname === env.VERSE_PUBLIC_DOMAIN) return await versePublic(request, env);
      if (env.VERSE_DOMAIN && hostname === env.VERSE_DOMAIN) return await serveVerse(request, env, ctx, verseMcp);
      const subrequests = new Subrequests();
      const llmSocket = llmSocketFor(env, subrequests);
      return await handle(request, env, () => openAIDeps(env, subrequests, llmSocket), ctx, subrequests);
    } catch (e) {
      console.error(e);
      return error(502, e instanceof Error ? e.message : String(e));
    }
  },
  // Once an hour (triggers in wrangler.jsonc).
  async scheduled(controller, env) {
    await visitOnTheHour(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
