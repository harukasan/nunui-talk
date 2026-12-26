import type { StoredEvent } from "../dashboard/event";
import { RECALL_MINUTES } from "../dashboard/recall";

// The events in the long-term memory (D1), which keeps all of them. The table
// is in migrations/memory.

// A nui that was silent for longer starts a new conversation. As far back as
// the LLM reads the recent conversation.
const PAUSE_MS = RECALL_MINUTES * 60 * 1000;

// Copies events, in the order of their ids. One that is there already is
// replaced, as is an earlier stage of the same exchange. `moved` are the former
// ids of nuis, whose events go to their new ids.
export async function copyEvents(
  db: D1Database,
  events: StoredEvent[],
  moved: { former: string; device_id: string }[],
): Promise<void> {
  const conversations = await conversationsOf(db, events);
  await db.batch([
    // One statement for all, since each one counts to the limit of an invocation.
    db
      .prepare(
        `INSERT OR REPLACE INTO events (id, nui_id, at, route, conversation_id, exchange_id, stage, event)
         SELECT value ->> 'id', value ->> 'deviceId', value ->> 'at', value ->> 'route',
           value ->> 'conversation', value ->> 'turn', value ->> 'stage', value ->> 'event'
         FROM json_each(?) ORDER BY key`,
      )
      .bind(JSON.stringify(events.map((event, i) => rowOf(event, conversations[i])))),
    ...moved.map(({ former, device_id }) =>
      db.prepare("UPDATE events SET nui_id = ? WHERE nui_id = ?").bind(device_id, former),
    ),
  ]);
}

// The id of the conversation of each event: that of the nui's event before it,
// or a new one after a pause.
async function conversationsOf(db: D1Database, events: StoredEvent[]): Promise<string[]> {
  const last = new Map<string | null, { at: number; conversation_id: string } | null>();
  const ids: string[] = [];
  for (const { deviceId, at } of events) {
    let before = last.get(deviceId);
    if (before === undefined) {
      // Not the events of this copy, in case it is done again.
      before = await db
        .prepare("SELECT at, conversation_id FROM events WHERE nui_id IS ? AND id < ? ORDER BY at DESC LIMIT 1")
        .bind(deviceId, events[0].id)
        .first<{ at: number; conversation_id: string }>();
    }
    const conversation_id = before && at - before.at <= PAUSE_MS ? before.conversation_id : crypto.randomUUID();
    last.set(deviceId, { at, conversation_id });
    ids.push(conversation_id);
  }
  return ids;
}

// What has a column of its own, and the rest as `event`. The store of the
// skills has the code of a version, so it is not written again each time.
function rowOf({ id, deviceId, at, route, turn, stage, ...event }: StoredEvent, conversation: string) {
  if (event.skillVersion !== undefined) delete event.code;
  return { id, deviceId, at, route, conversation, turn, stage, event };
}

export async function deleteEvents(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM events").run();
}
