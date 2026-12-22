import { DurableObject } from "cloudflare:workers";
import type { ModelUsage } from "../usage";
import type { NuiEvent, StoredEvent } from "./event";

// How many events of a route there are, and their mean times in ms.
export type RouteStats = {
  route: string;
  count: number;
  first: number;
  last: number;
  stt: number | null;
  speech: number | null;
  llm: number | null;
  choose: number | null;
  read: number | null;
};

// The events a page gets when it connects. Older ones come from list.
const RECENT = 30;
// The most a page gets when it connects again, of the events it missed.
const MISSED = 500;
// How many of the newest events recent reads at most, so that it does not
// parse every event. Ten minutes of the exhibition are far fewer.
const RECENT_SCAN = 2000;
// Only the newest are kept, so that the storage does not grow without end.
const MAX_EVENTS = 20000;

// The one store, which the routes write to and the pages read.
export function dashboardStore(env: Env) {
  return env.DASHBOARD.getByName("dashboard");
}

// Keeps the events of all the devices, and sends each new one to the pages
// open over a WebSocket. Clearing hides the events up to then from the pages,
// and keeps them.
export class DashboardStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL)");
    // The former ids of the nuis whose events were moved to their new ids.
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS moved (former TEXT PRIMARY KEY, device_id TEXT NOT NULL)");
    // The pages ping so that idle connections are not cut, without waking this.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  add({ formerDeviceId, ...event }: NuiEvent): void {
    if (formerDeviceId && event.deviceId) this.move(formerDeviceId, event.deviceId);
    const { id } = this.ctx.storage.sql
      .exec<{ id: number }>("INSERT INTO events (event) VALUES (?) RETURNING id", JSON.stringify(event))
      .one();
    this.ctx.storage.sql.exec("DELETE FROM events WHERE id <= ?", id - MAX_EVENTS);
    this.broadcast({ events: [{ id, ...event }] });
  }

  // Moves the events kept under a nui's former id to its id, the first time
  // the nui comes with both, so that its recent conversation carries over.
  private move(former: string, deviceId: string): void {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM moved WHERE former = ?", former).toArray().length > 0) return;
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        "UPDATE events SET event = json_set(event, '$.deviceId', ?) WHERE json_extract(event, '$.deviceId') = ?",
        deviceId,
        former,
      );
      sql.exec("INSERT INTO moved (former, device_id) VALUES (?, ?)", former, deviceId);
    });
  }

  // Hides the events so far from the pages, which become empty at once.
  clear(): void {
    const { last } = this.ctx.storage.sql.exec<{ last: number | null }>("SELECT MAX(id) AS last FROM events").one();
    const cleared = last ?? 0;
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('cleared', ?)", cleared);
    this.broadcast({ cleared });
  }

  // The whole events of a device since a time, oldest first, for the LLM to
  // read the recent conversation. Cleared ones too: clearing is for the pages.
  // With the nui's former id, its events kept under that id are moved first,
  // so that the first reply after the move reads them too.
  recent(deviceId: string | null, since: number, limit: number, formerDeviceId?: string): StoredEvent[] {
    if (formerDeviceId && deviceId) this.move(formerDeviceId, deviceId);
    const rows = this.ctx.storage.sql
      .exec<{ id: number; event: string }>(
        `SELECT id, event FROM events
         WHERE id > (SELECT MAX(id) FROM events) - ?
           AND json_extract(event, '$.deviceId') IS ? AND json_extract(event, '$.at') >= ?
           AND json_extract(event, '$.stage') IS NULL
         ORDER BY id DESC LIMIT ?`,
        // The minutes asked for are among the newest events, so only those are read.
        RECENT_SCAN,
        deviceId,
        since,
        limit,
      )
      .toArray();
    return rows.reverse().map(({ id, event }) => ({ id, ...(JSON.parse(event) as NuiEvent) }));
  }

  // For the admin page: the newest events before the id, cleared or not,
  // newest first, of a route and with a text in them if given.
  history(before: number | null, limit: number, route: string | null, text: string | null): StoredEvent[] {
    const rows = this.ctx.storage.sql
      .exec<{ id: number; event: string }>(
        `SELECT id, event FROM events WHERE id < ?
           AND (? IS NULL OR json_extract(event, '$.route') = ?)
           AND (? IS NULL OR instr(event, ?) > 0)
         ORDER BY id DESC LIMIT ?`,
        before ?? Number.MAX_SAFE_INTEGER,
        route,
        route,
        text,
        text,
        limit,
      )
      .toArray();
    return rows.map(({ id, event }) => ({ id, ...(JSON.parse(event) as NuiEvent) }));
  }

  // For the admin page: how many events of each route, their mean times, and
  // what they used of each model.
  stats(): { cleared: number; routes: RouteStats[]; usage: (ModelUsage & { route: string })[]; talks: number } {
    // The turns that a speaker started, not a code with think.
    const { talks } = this.ctx.storage.sql
      .exec<{ talks: number }>(
        `SELECT COUNT(*) AS talks FROM events
         WHERE json_extract(event, '$.route') IN ('GET /v1/live', 'POST /v1/talk')
           AND json_extract(event, '$.stage') IS NULL AND json_extract(event, '$.handedBack') IS NOT 1`,
      )
      .one();
    const usage = this.ctx.storage.sql
      .exec<ModelUsage & { route: string }>(
        `SELECT json_extract(e.event, '$.route') AS route, json_extract(u.value, '$.model') AS model,
           SUM(json_extract(u.value, '$.input')) AS input,
           SUM(json_extract(u.value, '$.cachedInput')) AS cachedInput,
           SUM(json_extract(u.value, '$.output')) AS output,
           SUM(json_extract(u.value, '$.audioSeconds')) AS audioSeconds,
           SUM(COALESCE(json_extract(u.value, '$.calls'), 0)) AS calls
         FROM events AS e, json_each(e.event, '$.usage') AS u
         WHERE json_extract(e.event, '$.stage') IS NULL
         GROUP BY route, model ORDER BY route, model`,
      )
      .toArray();
    const routes = this.ctx.storage.sql
      .exec<RouteStats>(
        `SELECT json_extract(event, '$.route') AS route, COUNT(*) AS count,
           MIN(json_extract(event, '$.at')) AS first, MAX(json_extract(event, '$.at')) AS last,
           AVG(json_extract(event, '$.timings.stt')) AS stt,
           AVG(json_extract(event, '$.timings.speech')) AS speech,
           AVG(json_extract(event, '$.timings.llm')) AS llm,
           AVG(json_extract(event, '$.timings.choose')) AS choose,
           AVG(json_extract(event, '$.timings.read')) AS read
         FROM events WHERE json_extract(event, '$.stage') IS NULL
         GROUP BY route ORDER BY count DESC`,
      )
      .toArray();
    return { cleared: this.cleared(), routes, usage, talks };
  }

  // Deletes every event, for when the exhibition is over. The pages empty.
  deleteAll(): void {
    this.ctx.storage.sql.exec("DELETE FROM events");
    this.ctx.storage.sql.exec("DELETE FROM settings WHERE key = 'cleared'");
    this.broadcast({ deleted: true });
  }

  // The nuis that sent events, and when each last did, newest first, for the
  // skills page to pick one. Without a client certificate the id is null.
  devices(): { deviceId: string | null; last: number }[] {
    return this.ctx.storage.sql
      .exec<{ deviceId: string | null; last: number }>(
        `SELECT json_extract(event, '$.deviceId') AS deviceId, MAX(json_extract(event, '$.at')) AS last
         FROM events GROUP BY 1 ORDER BY last DESC`,
      )
      .toArray();
  }

  // The last event that the pages do not show, or 0.
  private cleared(): number {
    return this.ctx.storage.sql.exec<{ value: number }>("SELECT value FROM settings WHERE key = 'cleared'").toArray()[0]?.value ?? 0;
  }

  private broadcast(message: object): void {
    const text = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(text);
      } catch {
        // The page has gone; the runtime drops the socket.
      }
    }
  }

  // The newest events before the id that the pages show, oldest first.
  list(before: number | null, limit: number): StoredEvent[] {
    const rows = this.ctx.storage.sql
      .exec<{ id: number; event: string }>(
        "SELECT id, event FROM events WHERE id < ? AND id > ? ORDER BY id DESC LIMIT ?",
        before ?? Number.MAX_SAFE_INTEGER,
        this.cleared(),
        limit,
      )
      .toArray();
    return rows.reverse().map(({ id, event }) => ({ id, ...(JSON.parse(event) as NuiEvent) }));
  }

  // The events after the id that the pages show, oldest first.
  since(after: number, limit: number): StoredEvent[] {
    const rows = this.ctx.storage.sql
      .exec<{ id: number; event: string }>(
        "SELECT id, event FROM events WHERE id > ? ORDER BY id LIMIT ?",
        Math.max(after, this.cleared()),
        limit,
      )
      .toArray();
    return rows.map(({ id, event }) => ({ id, ...(JSON.parse(event) as NuiEvent) }));
  }

  // A WebSocket for a page: the recent events first, then each new one. A page
  // that connects again gives ?after= the last id it has, and gets what it missed.
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("takes a WebSocket", { status: 426 });
    }
    const after = new URL(request.url).searchParams.get("after");
    const events = after !== null && /^\d+$/.test(after) ? this.since(Number(after), MISSED) : this.list(null, RECENT);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    // A page that missed a clear empties itself first.
    server.send(JSON.stringify({ cleared: this.cleared(), events }));
    return new Response(null, { status: 101, webSocket: client });
  }

  // The pages send only "ping", which the auto response answers.
  webSocketMessage(): void {}

  webSocketError(socket: WebSocket): void {
    socket.close(1011, "error");
  }
}
