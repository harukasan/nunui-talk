import { verifyAccess } from "./access";
import { verifyClientCert } from "./auth";
import { type Deps, llmSocketFor, openAIDeps, Subrequests } from "./deps";
import { error } from "./http";
import { ask } from "./routes/ask";
import type { Route } from "./routes/context";
import { code } from "./routes/code";
import { DASHBOARD_ROUTES } from "./routes/dashboard";
import { fix } from "./routes/fix";
import { hear } from "./routes/hear";
import { live } from "./routes/live";
import { rpc } from "./routes/rpc";
import { said } from "./routes/said";
import { talk } from "./routes/talk";
import { text } from "./routes/text";
import { timedDeps, Timings } from "./timing";

export { DashboardStore } from "./dashboard/store";
export { SkillStore } from "./skills/former";
export { Simulator } from "./sim/simulator";
export { SkillCodingJobWorkflow } from "./skills/coding/workflow";

// The routes that need the client certificate. Workers takes every export of
// this module as a handler, a Durable Object or a Workflow, so only those may be
// exported here.
const ROUTES: Record<string, Route> = {
  "POST /v1/talk": talk,
  "GET /v1/live": live,
  "GET /v1/hear": hear,
  "POST /v1/text": text,
  "POST /v1/fix": fix,
  "POST /v1/ask": ask,
  "POST /v1/said": said,
  "GET /v1/rpc": rpc,
  "GET /v1/code": code,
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
  return handler({ request, env, deps, timings, ctx, route, deviceId: auth.deviceId, formerDeviceId: auth.formerDeviceId, makeDeps, subrequests });
}

export default {
  async fetch(request, env, ctx) {
    try {
      const subrequests = new Subrequests();
      const llmSocket = llmSocketFor(env, subrequests);
      return await handle(request, env, () => openAIDeps(env, subrequests, llmSocket), ctx, subrequests);
    } catch (e) {
      console.error(e);
      return error(502, e instanceof Error ? e.message : String(e));
    }
  },
} satisfies ExportedHandler<Env>;
