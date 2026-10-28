import type { Deps } from "../deps";
import type { LiveSocketOptions } from "../live/socket";
import type { Timings } from "../timing";

// What every route gets. `deps` records how long its calls take in `timings`.
export interface RouteContext {
  request: Request;
  env: Env;
  deps: Deps;
  timings: Timings;
  ctx?: ExecutionContext;
  // Such as "POST /v1/talk", for the logs.
  route: string;
  deviceId: string | null;
}

export type Route = (c: RouteContext) => Promise<Response> | Response;

// What /v1/live and /v1/hear give acceptLiveTurn besides the reply.
export function liveSocketOptions(c: RouteContext): Omit<LiveSocketOptions, "reply"> {
  const started = Date.now();
  return {
    maxBytes: Number(c.env.MAX_AUDIO_BYTES),
    transcribe: c.deps.transcribe,
    detectEnd: c.deps.detectEnd,
    done: (ended) =>
      console.log({ route: c.route, deviceId: c.deviceId, ended, totalMs: Date.now() - started, ...c.timings.toJSON() }),
    waitUntil: c.ctx && ((promise) => c.ctx?.waitUntil(promise)),
  };
}
