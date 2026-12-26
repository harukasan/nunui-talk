// The events in the long-term memory (D1), which keeps all of them. The table
// is in migrations/memory.

// Copies events, given as their ids and JSON. Copying one again replaces it.
// `moved` are the former ids of nuis, whose events go to their new ids.
export async function copyEvents(
  db: D1Database,
  events: { id: number; event: string }[],
  moved: { former: string; device_id: string }[],
): Promise<void> {
  // One statement for all, since each one counts to the limit of an invocation.
  const values = `[${events.map(({ id, event }) => `{"id":${id},"event":${event}}`).join(",")}]`;
  await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO events (id, nui_id, at, route, turn, stage, event)
         SELECT value ->> '$.id', value ->> '$.event.deviceId', value ->> '$.event.at', value ->> '$.event.route',
           value ->> '$.event.turn', value ->> '$.event.stage', json_remove(value -> '$.event', '$.deviceId')
         FROM json_each(?)`,
      )
      .bind(values),
    ...moved.map(({ former, device_id }) =>
      db.prepare("UPDATE events SET nui_id = ? WHERE nui_id = ?").bind(device_id, former),
    ),
  ]);
}

export async function deleteEvents(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM events").run();
}
