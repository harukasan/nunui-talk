import type { StoredEvent } from "./event";

// How far back the LLM may read, and how much of it.
export const RECALL_MINUTES = 10;
const RECALL_EVENTS = 40;
// Only the newest program goes in, cut if long, as its start tells the game's
// state; the older ones are mostly the same game again.
const CODE_CHARS = 1500;
// The whole text at most, keeping the newest, so that the reply stays fast.
const TOTAL_CHARS = 6000;
// The event that says a tap stopped the nui in the middle of the turn.
export const STOPPED_ROUTE = "stopped";
// The events that say that the code started a skill on the device, how the
// skill went, and that a coding job began. Only the pages show them: the reply before them tells the
// LLM the same.
export const SKILL_STARTED_ROUTE = "skill started";
export const SKILL_ENDED_ROUTE = "skill ended";
export const SKILL_CODING_JOB_ROUTE = "skill coding job";
const NOT_RECALLED = new Set([STOPPED_ROUTE, SKILL_STARTED_ROUTE, SKILL_ENDED_ROUTE, SKILL_CODING_JOB_ROUTE]);
// What the code looked up with web_search.
export const WEB_SEARCH_ROUTE = "web_search";
const STOPPED_NOTE = "（ここで頭をたたかれて、話すのを途中でやめた。このときのプログラムは動いていない）";

// The turns that a tap cut off, which may be recorded before or after them.
function stoppedTurns(events: StoredEvent[]): Set<string> {
  return new Set(events.filter((e) => e.route === STOPPED_ROUTE && e.turn).map((e) => e.turn as string));
}

// The recent conversation on a device, as text for the LLM.
export async function recentConversation(
  store: { recent(deviceId: string | null, since: number, limit: number): Promise<StoredEvent[]> | StoredEvent[] },
  deviceId: string | null,
  now = Date.now(),
): Promise<string> {
  const events = await store.recent(deviceId, now - RECALL_MINUTES * 60_000, RECALL_EVENTS);
  if (events.length === 0) return `直近${RECALL_MINUTES}分の会話の記録はありません。`;
  const stopped = stoppedTurns(events);
  const turns = events.filter((e) => !NOT_RECALLED.has(e.route));
  const newestCode = turns.findLast((e) => e.code)?.id;
  const lines = turns.map((e) => describe(e, e.id === newestCode, e.turn !== undefined && stopped.has(e.turn)));
  // Drop the oldest while the text is too long.
  while (lines.length > 1 && lines.join("\n").length > TOTAL_CHARS) lines.shift();
  return [`直近${RECALL_MINUTES}分の会話の記録（古い順）:`, ...lines].join("\n");
}

function describe(event: StoredEvent, withCode: boolean, stopped = false): string {
  const time = new Date(event.at).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo" });
  const lines: string[] = [];
  switch (event.route) {
    case "GET /v1/hear":
      lines.push(
        `listenで聞いた: 「${event.transcript}」` +
          (event.choices ? ` 選択肢[${event.choices.join("、")}]` : "") +
          (event.choice !== undefined ? ` → ${event.choice ?? "なし"}` : ""),
      );
      break;
    case "POST /v1/ask":
      lines.push(`askで考えた: ${event.transcript} → ${event.speech || "なし"}`);
      break;
    case WEB_SEARCH_ROUTE:
      lines.push(`web_searchで調べた: ${event.transcript} → ${event.found ? JSON.stringify(event.found) : "なし"}`);
      break;
    case "code say":
      lines.push(`ぬい（プログラム）: ${event.said?.join(" / ") ?? ""}`);
      break;
    case "POST /v1/fix":
      lines.push(`プログラムがエラーになり直した: ${event.error?.split("\n")[0] ?? ""}`);
      break;
    default:
      lines.push(event.handedBack ? `thinkで渡された: ${event.transcript}` : `相手: ${event.transcript || "（聞こえなかった）"}`);
      if (event.speech) lines.push(`ぬい: ${event.speech}`);
      if (event.proposal) lines.push(`（わざ「${event.proposal}」をつくってよいか聞いた）`);
  }
  if (event.code && !withCode) lines.push("（プログラムあり）");
  if (event.code && withCode) {
    const code = event.code.length > CODE_CHARS ? `${event.code.slice(0, CODE_CHARS)}\n…` : event.code;
    lines.push(`プログラム:\n${code}`);
  }
  if (stopped) lines.push(STOPPED_NOTE);
  return `[${time}] ${lines.join("\n")}`;
}

// The last turns on a device, so that a question that goes on from them
// (さいしんばーじょんは？ after Ruby) is understood. Only what was said, and
// only from the last minutes, as another child may have come since.
export const CONTEXT_MINUTES = 3;
const CONTEXT_TURNS = 2;
const TURN_ROUTES = new Set(["GET /v1/live", "POST /v1/talk", "POST /v1/text"]);

export async function lastTurns(
  store: { recent(deviceId: string | null, since: number, limit: number): Promise<StoredEvent[]> | StoredEvent[] },
  deviceId: string | null,
  now = Date.now(),
): Promise<string | null> {
  const events = await store.recent(deviceId, now - CONTEXT_MINUTES * 60_000, 10);
  const stopped = stoppedTurns(events);
  const turns = events.filter((e) => TURN_ROUTES.has(e.route) && e.transcript !== "").slice(-CONTEXT_TURNS);
  if (turns.length === 0) return null;
  const lines = turns.map((e) => {
    const ago = Math.max(1, Math.round((now - e.at) / 1000));
    const said = e.handedBack ? `（コードが聞いたこと）${e.transcript}` : e.transcript;
    const cut = e.turn !== undefined && stopped.has(e.turn) ? "（途中で頭をたたかれてやめた）" : "";
    return `- ${ago}秒前 相手: ${said} / ぬい${e.mood ? `（気分: ${e.mood}）` : ""}: ${e.speech ?? ""}${cut}`;
  });
  return ["直前のやりとり（話のつづきなら使い、関係なければ気にしない）:", ...lines].join("\n");
}
