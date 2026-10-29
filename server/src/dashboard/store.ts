import { DurableObject } from "cloudflare:workers";
import type { NuiEvent, StoredEvent } from "./event";

// The events a page gets when it connects. Older ones come from list.
const RECENT = 30;
// Only the newest are kept, so that the storage does not grow without end.
const MAX_EVENTS = 20000;

// Keeps the events of all the devices, and sends each new one to the pages
// open over a WebSocket. There is one, named "dashboard".
export class DashboardStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL)");
    // The pages ping so that idle connections are not cut, without waking this.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  add(event: NuiEvent): void {
    const { id } = this.ctx.storage.sql
      .exec<{ id: number }>("INSERT INTO events (event) VALUES (?) RETURNING id", JSON.stringify(event))
      .one();
    this.ctx.storage.sql.exec("DELETE FROM events WHERE id <= ?", id - MAX_EVENTS);
    const message = JSON.stringify({ events: [{ id, ...event }] });
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(message);
      } catch {
        // The page has gone; the runtime drops the socket.
      }
    }
  }

  // The newest events before the id, oldest first.
  list(before: number | null, limit: number): StoredEvent[] {
    const rows = this.ctx.storage.sql
      .exec<{ id: number; event: string }>(
        "SELECT id, event FROM events WHERE id < ? ORDER BY id DESC LIMIT ?",
        before ?? Number.MAX_SAFE_INTEGER,
        limit,
      )
      .toArray();
    return rows.reverse().map(({ id, event }) => ({ id, ...(JSON.parse(event) as NuiEvent) }));
  }

  // A WebSocket for a page: the recent events first, then each new one.
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("takes a WebSocket", { status: 426 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ events: this.list(null, RECENT) }));
    return new Response(null, { status: 101, webSocket: client });
  }
}
