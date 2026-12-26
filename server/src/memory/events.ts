import type { StoredEvent } from "../dashboard/event";

// The events in the long-term memory (D1), which keeps all of them. The table
// is in migrations/memory.

// Copies events that are over, in the order of their ids. One that is there
// already is replaced, as is an earlier stage of the same exchange, which the
// store may hold from before it kept only the last. `moved` are the former
// ids of nuis, whose events go to their new ids.
export async function copyEvents(
  db: D1Database,
  events: StoredEvent[],
  moved: { former: string; device_id: string }[],
): Promise<void> {
  await db.batch([
    // One statement for all, since each one counts to the limit of an invocation.
    db
      .prepare(
        `INSERT OR REPLACE INTO events (id, nui_id, at, route, exchange_id, stage, event)
         SELECT value ->> 'id', value ->> 'deviceId', value ->> 'at', value ->> 'route',
           value ->> 'turn', value ->> 'stage', value ->> 'event'
         FROM json_each(?) ORDER BY key`,
      )
      .bind(JSON.stringify(events.map(rowOf))),
    ...moved.map(({ former, device_id }) =>
      db.prepare("UPDATE events SET nui_id = ? WHERE nui_id = ?").bind(device_id, former),
    ),
  ]);
}

// What has a column of its own, and the rest as `event`. The store of the
// skills has the code of a version, so it is not written again each time.
function rowOf({ id, deviceId, at, route, turn, stage, ...event }: StoredEvent) {
  if (event.skillVersion !== undefined) delete event.code;
  return { id, deviceId, at, route, turn, stage, event };
}

export async function deleteEvents(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM events").run();
}
