import { DurableObject } from "cloudflare:workers";
import { cut, deleteEpisodes, type EpisodeEvent, QUIET_MS, writeEpisodes } from "../memory/episodes";
import type { ModelUsage } from "../../usage";
import type { NuiEvent, StoredEvent } from "./event";
import { STOPPED_ROUTE, WEB_SEARCH_ROUTE } from "./recall";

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
// Only the newest are kept here, so that the pages stay fast. What was said in
// them goes to the long-term memory (D1) first.
const MAX_EVENTS = 20000;
// How long to wait after the long-term memory did not take an episode.
const RETRY_MS = 5 * 60 * 1000;
// How long an exchange may take. One that still has no whole reply after this
// failed on the way.
const EXCHANGE_MS = 5 * 60 * 1000;
// How many of the last searches of a question foundBefore reads.
const FOUND_SEARCHES = 20;
// The most of a nui's events to remember at once, in events and in characters of
// their JSON, so that they fit in memory. One that is longer goes alone.
const ROUND_EVENTS = 500;
const ROUND_CHARS = 500_000;

// The one store, which the routes write to and the pages read.
export function dashboardStore(env: Env) {
  return env.DASHBOARD.getByName("dashboard");
}

// Keeps the events of all the devices, and sends each new one to the pages
// open over a WebSocket. Clearing hides the events up to then from the pages,
// and keeps them. This is the working memory: what is going on is only here. Once
// it is quiet, an alarm moves the episode to the long-term memory in D1. One that
// D1 does not take stays here and is tried again, and the nui never waits for it.
export class DashboardStore extends DurableObject<Env> {
  // The last work on D1. A deletion must not overtake a write.
  private working: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL)");
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS events_by_turn ON events (json_extract(event, '$.turn'))");
    ctx.storage.sql.exec(
      `CREATE INDEX IF NOT EXISTS events_by_search ON events (json_extract(event, '$.transcript'))
         WHERE json_extract(event, '$.route') = '${WEB_SEARCH_ROUTE}'`,
    );
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL)");
    // The former ids of the nuis whose events were moved to their new ids.
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS moved (former TEXT PRIMARY KEY, device_id TEXT NOT NULL)");
    this.addMemoryColumns();
    // The pages ping so that idle connections are not cut, without waking this.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // `episode_id` is the episode of an event, once it is cut, and `remembered` is 1
  // when that is in D1.
  private addMemoryColumns(): void {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM pragma_table_info('events') WHERE name = 'remembered'").toArray().length === 0) {
      this.ctx.storage.transactionSync(() => {
        sql.exec("ALTER TABLE events ADD COLUMN episode_id TEXT");
        sql.exec("ALTER TABLE events ADD COLUMN remembered INTEGER NOT NULL DEFAULT 0");
        // The stages from before a turn was kept once.
        sql.exec(
          `DELETE FROM events WHERE json_extract(event, '$.stage') IS NOT NULL AND EXISTS (
             SELECT 1 FROM events AS later WHERE json_extract(later.event, '$.turn') = json_extract(events.event, '$.turn')
               AND later.id > events.id AND json_extract(later.event, '$.route') <> ?)`,
          STOPPED_ROUTE,
        );
      });
    }
    sql.exec("CREATE INDEX IF NOT EXISTS events_by_remembered ON events (remembered, id)");
  }

  async add({ formerDeviceId, ...event }: NuiEvent): Promise<void> {
    if (formerDeviceId && event.deviceId) this.move(formerDeviceId, event.deviceId);
    if (event.turn && event.route !== STOPPED_ROUTE && !this.replaceStages(event.turn, event.stage)) return;
    const { id } = this.ctx.storage.sql
      .exec<{ id: number }>("INSERT INTO events (event) VALUES (?) RETURNING id", JSON.stringify(event))
      .one();
    this.ctx.storage.sql.exec("DELETE FROM events WHERE id <= ? AND remembered = 1", id - MAX_EVENTS);
    this.broadcast({ events: [{ id, ...event }] });
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + QUIET_MS);
  }

  // Tells the open pages that a nui began to listen to a turn, or stopped with
  // nothing to record. Not kept: the events of the turn replace it soon.
  listening(turn: string, on: boolean): void {
    this.broadcast({ listening: { turn, on } });
  }

  // Deletes the stages of a turn that the next one replaces, so that a turn is
  // kept once. Returns false for a stage that came after the whole reply.
  private replaceStages(turn: string, stage: NuiEvent["stage"]): boolean {
    const sql = this.ctx.storage.sql;
    if (stage) {
      const whole = sql.exec(
        `SELECT 1 FROM events WHERE json_extract(event, '$.turn') = ?
           AND json_extract(event, '$.stage') IS NULL AND json_extract(event, '$.route') <> ?`,
        turn,
        STOPPED_ROUTE,
      );
      if (whole.toArray().length > 0) return false;
    }
    sql.exec("DELETE FROM events WHERE json_extract(event, '$.turn') = ? AND json_extract(event, '$.stage') IS NOT NULL", turn);
    return true;
  }

  // Moves the episodes that are over to the long-term memory. The first time these
  // are all the events kept so far.
  async alarm(): Promise<void> {
    try {
      const next = await this.oneByOne(() => this.remember());
      if (next !== null) await this.ctx.storage.setAlarm(next);
    } catch (e) {
      console.error("the episodes were not written to D1", e);
      await this.ctx.storage.setAlarm(Date.now() + RETRY_MS);
    }
  }

  // Writes the oldest episodes of each nui that are not in D1 yet. Returns when to
  // go on, or null if nothing is left.
  private async remember(): Promise<number | null> {
    const sql = this.ctx.storage.sql;
    const nuis = sql
      .exec<{ deviceId: string | null }>("SELECT DISTINCT json_extract(event, '$.deviceId') AS deviceId FROM events WHERE remembered = 0")
      .toArray();
    let next: number | null = null;
    for (const { deviceId } of nuis) {
      const now = Date.now();
      const { events, more, goingOn } = this.notRemembered(deviceId, now);
      // The last episode goes on in what was not read, or until what is going on.
      const { over, open } = cut(events, more ? null : (goingOn?.at ?? now));
      // One that fills a round is long enough.
      if (more && over.length === 0) over.push(open);
      if (over.length > 0) await this.write(over);
      const last = goingOn ?? open.at(-1);
      if (more || last) next = Math.min(next ?? Infinity, more ? now : last!.at + QUIET_MS);
    }
    return next;
  }

  // The oldest events of a nui that are not in D1 yet, up to an exchange that is
  // going on, and whether there are more than one round takes.
  private notRemembered(
    deviceId: string | null,
    now: number,
  ): { events: EpisodeEvent[]; more: boolean; goingOn?: NuiEvent } {
    const events: EpisodeEvent[] = [];
    let chars = 0;
    for (const row of this.ctx.storage.sql.exec<{ id: number; event: string; episode_id: string | null }>(
      `SELECT id, event, episode_id FROM events WHERE remembered = 0 AND json_extract(event, '$.deviceId') IS ?
       ORDER BY id LIMIT ?`,
      deviceId,
      ROUND_EVENTS + 1,
    )) {
      chars += row.event.length;
      if (events.length === ROUND_EVENTS || (events.length > 0 && chars > ROUND_CHARS)) return { events, more: true };
      const event = JSON.parse(row.event) as NuiEvent;
      if (event.stage && now - event.at < EXCHANGE_MS) return { events, more: false, goingOn: event };
      events.push({ ...event, id: row.id, episodeId: row.episode_id });
    }
    return { events, more: false };
  }

  // The ids of the episodes are kept here before they are written, so that one
  // that is written again is the same.
  private async write(over: EpisodeEvent[][]): Promise<void> {
    const sql = this.ctx.storage.sql;
    const episodes = over.map((events) => ({ id: events[0].episodeId ?? crypto.randomUUID(), events }));
    for (const { id, events } of episodes) {
      if (events[0].episodeId !== null) continue;
      sql.exec("UPDATE events SET episode_id = ? WHERE id IN (SELECT value FROM json_each(?))", id, JSON.stringify(events.map((e) => e.id)));
    }
    // The episodes may have been written under a former id before it was moved.
    const moved = sql.exec<{ former: string; device_id: string }>("SELECT former, device_id FROM moved").toArray();
    await writeEpisodes(this.env.DB, episodes, moved);
    sql.exec(
      "UPDATE events SET remembered = 1 WHERE episode_id IN (SELECT value FROM json_each(?))",
      JSON.stringify(episodes.map(({ id }) => id)),
    );
  }

  private oneByOne<T>(work: () => Promise<T>): Promise<T> {
    const done = this.working.then(work);
    this.working = done.catch(() => {});
    return done;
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

  // What the last searches of the question by the code on a device found
  // (web_search), newest first, so that the next one finds something else.
  foundBefore(deviceId: string | null, question: string): Record<string, string>[] {
    return this.ctx.storage.sql
      .exec<{ found: string }>(
        // The route is written out, as events_by_search has it.
        `SELECT json_extract(event, '$.found') AS found FROM events
         WHERE json_extract(event, '$.route') = '${WEB_SEARCH_ROUTE}' AND json_extract(event, '$.transcript') = ?
           AND json_extract(event, '$.deviceId') IS ? AND json_extract(event, '$.found') IS NOT NULL
         ORDER BY id DESC LIMIT ?`,
        question,
        deviceId,
        FOUND_SEARCHES,
      )
      .toArray()
      .flatMap(({ found }) => JSON.parse(found) as Record<string, string>[]);
  }

  // The newest events of a device that are not in D1 yet, oldest first, for the
  // search in the long-term memory.
  notMoved(deviceId: string | null, formerDeviceId?: string): EpisodeEvent[] {
    if (formerDeviceId && deviceId) this.move(formerDeviceId, deviceId);
    const rows = this.ctx.storage.sql
      .exec<{ id: number; event: string; episode_id: string | null }>(
        `SELECT id, event, episode_id FROM events WHERE remembered = 0 AND json_extract(event, '$.deviceId') IS ?
           AND json_extract(event, '$.stage') IS NULL
         ORDER BY id DESC LIMIT ?`,
        deviceId,
        ROUND_EVENTS,
      )
      .toArray();
    return rows.reverse().map(({ id, event, episode_id }) => ({ ...(JSON.parse(event) as NuiEvent), id, episodeId: episode_id }));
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

  // Deletes every event so far, here and in D1, for when the exhibition is
  // over. The pages empty. If D1 fails, nothing is deleted.
  async deleteAll(): Promise<void> {
    await this.oneByOne(async () => {
      const { last } = this.ctx.storage.sql.exec<{ last: number | null }>("SELECT MAX(id) AS last FROM events").one();
      await deleteEpisodes(this.env.DB);
      // Not the events that came in the meantime.
      this.ctx.storage.sql.exec("DELETE FROM events WHERE id <= ?", last ?? 0);
      this.ctx.storage.sql.exec("DELETE FROM settings WHERE key = 'cleared'");
      this.broadcast({ deleted: true });
    });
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
