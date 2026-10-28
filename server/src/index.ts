import { verifyClientCert } from "./auth";
import { type Deps, openAIDeps } from "./deps";
import { error } from "./http";
import type { Route } from "./routes/context";
import { fix } from "./routes/fix";
import { hear } from "./routes/hear";
import { live } from "./routes/live";
import { talk } from "./routes/talk";
import { text } from "./routes/text";
import { timedDeps, Timings } from "./timing";

// The routes that need the client certificate. Workers takes every export of
// this module as a handler, so only functions may be exported here.
const ROUTES: Record<string, Route> = {
  "POST /v1/talk": talk,
  "GET /v1/live": live,
  "GET /v1/hear": hear,
  "POST /v1/text": text,
  "POST /v1/fix": fix,
};

export async function handle(request: Request, env: Env, deps: Deps, ctx?: ExecutionContext): Promise<Response> {
  const timings = new Timings();
  const start = Date.now();
  const response = await dispatch(request, env, timedDeps(deps, timings), timings, ctx);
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
  deps: Deps,
  timings: Timings,
  ctx?: ExecutionContext,
): Promise<Response> {
  const route = `${request.method} ${new URL(request.url).pathname}`;
  if (route === "GET /healthz") return new Response("ok");

  const auth = verifyClientCert(request, env);
  if (!auth.ok) return error(403, "client certificate required");

  const handler = ROUTES[route];
  if (!handler) return error(404, "not found");
  return handler({ request, env, deps, timings, ctx, route, deviceId: auth.deviceId });
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, openAIDeps(env), ctx);
    } catch (e) {
      console.error(e);
      return error(502, e instanceof Error ? e.message : String(e));
    }
  },
} satisfies ExportedHandler<Env>;
