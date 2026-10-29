import type { StoredEvent } from "./event";

// How far back the LLM may read, and how much of it.
export const RECALL_MINUTES = 10;
const RECALL_EVENTS = 40;
// A long program is cut, as its start tells the game.
const CODE_CHARS = 1500;

// The recent conversation on a device, as text for the LLM.
export async function recentConversation(
  store: { recent(deviceId: string | null, since: number, limit: number): Promise<StoredEvent[]> | StoredEvent[] },
  deviceId: string | null,
  now = Date.now(),
): Promise<string> {
  const events = await store.recent(deviceId, now - RECALL_MINUTES * 60_000, RECALL_EVENTS);
  if (events.length === 0) return `直近${RECALL_MINUTES}分の会話の記録はありません。`;
  return [`直近${RECALL_MINUTES}分の会話の記録（古い順）:`, ...events.map(describe)].join("\n");
}

function describe(event: StoredEvent): string {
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
  if (event.code) {
    const code = event.code.length > CODE_CHARS ? `${event.code.slice(0, CODE_CHARS)}\n…` : event.code;
    lines.push(`プログラム:\n${code}`);
  }
  return `[${time}] ${lines.join("\n")}`;
}
