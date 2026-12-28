import { error, json } from "../http";
import { RPC_NOTIFICATIONS, rpcMethods } from "../rpc/methods";
import { RPC_VERSIONS } from "../rpc/protocol";
import { RpcSession } from "../rpc/session";
import type { RouteContext } from "../conversation/context";

// GET /v1/rpc?v=1: ぬいRPC (docs/rpc.md), the calls of the nui over one
// WebSocket that it keeps open while it goes on calling.
//
// The Worker accepts the WebSocket, not a Durable Object: a Worker is not
// billed for the time a socket stays open, and a Durable Object is.
export function rpc(c: RouteContext): Response {
  if (c.request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return error(426, "/v1/rpc takes a WebSocket");
  }
  const version = Number(new URL(c.request.url).searchParams.get("v"));
  if (!RPC_VERSIONS.includes(version)) {
    return json({ error: "unsupported rpc version", supported: RPC_VERSIONS }, 400);
  }
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  const session = new RpcSession(
    {
      send: (frame) => server.send(frame),
      close: (code, reason) => server.close(code, reason),
    },
    rpcMethods(c),
    {
      idleMs: Number(c.env.RPC_IDLE_MS),
      maxMs: Number(c.env.RPC_MAX_MS),
      maxCalls: Number(c.env.RPC_MAX_CALLS),
      maxSubrequests: Number(c.env.RPC_MAX_SUBREQUESTS),
      subrequests: () => c.subrequests.count,
      notifications: RPC_NOTIFICATIONS,
    },
  );
  // Binary frames may come as a Blob, which is read asynchronously, so keep
  // the order: "end" must not overtake the audio before it.
  let received = Promise.resolve();
  server.addEventListener("message", (event) => {
    const data = event.data as string | ArrayBuffer | Blob;
    received = received
      .then(async () => {
        if (typeof data === "string") session.text(data);
        else session.binary(new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data));
      })
      .catch((e) => console.warn({ route: c.route, message: e instanceof Error ? e.message : String(e) }));
  });
  server.addEventListener("close", () => session.closed());
  server.addEventListener("error", () => session.closed());
  const opened = Date.now();
  console.log({ route: c.route, deviceId: c.deviceId, rpc: "open" });
  // The connection to the LLM lasts as long as that of the nui.
  void session.done.then(() => c.deps.llmSocket?.close());
  // The calls go on after the 101 response.
  c.ctx?.waitUntil(session.done.then(() => console.log({ route: c.route, deviceId: c.deviceId, rpc: "closed", totalMs: Date.now() - opened })));
  return new Response(null, { status: 101, webSocket: client });
}
