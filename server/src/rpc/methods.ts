import type { ZodType } from "zod";
import { askReply } from "../routes/ask";
import { callContext, recordSaid, type RouteContext } from "../routes/context";
import { fixReply } from "../routes/fix";
import { AskRequest, FixRequest, SaidRequest } from "../schema";
import { RpcError } from "./protocol";
import type { RpcCall, RpcMethod } from "./session";

// The methods that the nui sends as notifications, without an id.
export const RPC_NOTIFICATIONS: ReadonlySet<string> = new Set(["said"]);

// The methods of ぬいRPC the nui calls, for one connection. Each call gets its
// own context and is recorded under the route it would have had before
// ぬいRPC, so that the dashboard shows it as before.
export function rpcMethods(c: RouteContext): Record<string, RpcMethod> {
  return {
    ping: async () => {},
    ask: method(c, "POST /v1/ask", AskRequest, (call, params) => askReply(call, params)),
    fix: method(c, "POST /v1/fix", FixRequest, (call, params) => fixReply(call, params)),
    // A notification: what the code said with say after its last listen.
    said: method(c, "code say", SaidRequest, async (call, params) => recordSaid(call, params.said)),
  };
}

// A method whose params the schema checks, run in a context of its own.
function method<T>(
  c: RouteContext,
  route: string,
  schema: ZodType<T>,
  run: (call: RouteContext, params: T, rpc: RpcCall) => Promise<object | void>,
): RpcMethod {
  return async (rpc) => {
    const parsed = schema.safeParse(rpc.params ?? {});
    if (!parsed.success) throw new RpcError("bad_params", parsed.error.message);
    const call = callContext(c, route, rpc.method);
    const started = Date.now();
    try {
      return await run(call, parsed.data, rpc);
    } finally {
      console.log({ rpc: rpc.method, id: rpc.id, deviceId: c.deviceId, totalMs: Date.now() - started, ...call.timings.toJSON() });
    }
  };
}
