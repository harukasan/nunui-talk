import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../src/dashboard/event";
import { recentConversation } from "../src/dashboard/recall";

const NOW = Date.UTC(2026, 9, 29, 6, 0, 0);

function storeOf(events: StoredEvent[]) {
  return { recent: (_deviceId: string | null, since: number) => events.filter((e) => e.at >= since) };
}

describe("recentConversation", () => {
  it("tells what was said, heard and asked, oldest first", async () => {
    const text = await recentConversation(
      storeOf([
        { id: 1, at: NOW - 60_000, route: "GET /v1/live", deviceId: "d", transcript: "しりとりしよう", speech: "いいよ。", code: "used = []", timings: {} },
        { id: 2, at: NOW - 50_000, route: "GET /v1/hear", deviceId: "d", transcript: "りんご。", choice: "りんご", timings: {} },
        { id: 3, at: NOW - 40_000, route: "POST /v1/ask", deviceId: "d", transcript: "「ご」ではじまる", speech: "ごりら", timings: {} },
      ]),
      "d",
      NOW,
    );
    expect(text).toContain("[14:59:00] 相手: しりとりしよう\nぬい: いいよ。\nプログラム:\nused = []");
    expect(text).toContain("listenで聞いた: 「りんご。」 → りんご");
    expect(text).toContain("askで考えた: 「ご」ではじまる → ごりら");
    expect(text.indexOf("しりとりしよう")).toBeLessThan(text.indexOf("ごりら"));
  });

  it("says when there is nothing", async () => {
    expect(await recentConversation(storeOf([]), "d", NOW)).toBe("直近10分の会話の記録はありません。");
  });
});
