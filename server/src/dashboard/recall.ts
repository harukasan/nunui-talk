import type { StoredEvent } from "./event";

// How far back the LLM may read, and how much of it.
export const RECALL_MINUTES = 10;
const RECALL_EVENTS = 40;
// Only the newest program goes in, cut if long, as its start tells the game's
// state; the older ones are mostly the same game again.
const CODE_CHARS = 1500;
// The whole text at most, keeping the newest, so that the reply stays fast.
const TOTAL_CHARS = 6000;

// The recent conversation on a device, as text for the LLM.
export async function recentConversation(
  store: { recent(deviceId: string | null, since: number, limit: number): Promise<StoredEvent[]> | StoredEvent[] },
  deviceId: string | null,
  now = Date.now(),
): Promise<string> {
  const events = await store.recent(deviceId, now - RECALL_MINUTES * 60_000, RECALL_EVENTS);
  if (events.length === 0) return `直近${RECALL_MINUTES}分の会話の記録はありません。`;
  const newestCode = events.findLast((e) => e.code)?.id;
  const lines = events.map((e) => describe(e, e.id === newestCode));
  // Drop the oldest while the text is too long.
  while (lines.length > 1 && lines.join("\n").length > TOTAL_CHARS) lines.shift();
  return [`直近${RECALL_MINUTES}分の会話の記録（古い順）:`, ...lines].join("\n");
}

function describe(event: StoredEvent, withCode: boolean): string {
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
    case "POST /v1/fix":
      lines.push(`プログラムがエラーになり直した: ${event.error?.split("\n")[0] ?? ""}`);
      break;
    default:
      lines.push(event.handedBack ? `thinkで渡された: ${event.transcript}` : `相手: ${event.transcript || "（聞こえなかった）"}`);
      if (event.speech) lines.push(`ぬい: ${event.speech}`);
  }
  if (event.code && !withCode) lines.push("（プログラムあり）");
  if (event.code && withCode) {
    const code = event.code.length > CODE_CHARS ? `${event.code.slice(0, CODE_CHARS)}\n…` : event.code;
    lines.push(`プログラム:\n${code}`);
  }
  return `[${time}] ${lines.join("\n")}`;
}
