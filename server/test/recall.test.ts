import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../src/models/conversation/event";
import { lastTurns, recentConversation } from "../src/models/conversation/recall";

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
        { id: 4, at: NOW - 30_000, route: "code say", deviceId: "d", transcript: "", said: ["ごりら。", "らから/はじまる/ことば。"], timings: {} },
      ]),
      "d",
      NOW,
    );
    expect(text).toContain("[14:59:00] 相手: しりとりしよう\nぬい: いいよ。\nプログラム:\nused = []");
    expect(text).toContain("listenで聞いた: 「りんご。」 → りんご");
    expect(text).toContain("askで考えた: 「ご」ではじまる → ごりら");
    expect(text).toContain("ぬい（プログラム）: ごりら。 / らから/はじまる/ことば。");
    expect(text.indexOf("しりとりしよう")).toBeLessThan(text.indexOf("ごりら"));
  });

  it("tells that a tap cut off a turn, and that its program did not run", async () => {
    const text = await recentConversation(
      storeOf([
        { id: 1, at: NOW - 60_000, route: "GET /v1/live", deviceId: "d", transcript: "ゲームしよう", speech: "いいよ。ながい/せつめい。", code: "game = 1", turn: "t1", timings: {} },
        { id: 2, at: NOW - 50_000, route: "stopped", deviceId: "d", transcript: "", turn: "t1", timings: {} },
      ]),
      "d",
      NOW,
    );
    expect(text).toContain("game = 1\n（ここで頭をたたかれて、話すのを途中でやめた。このときのプログラムは動いていない）");
    expect(text.match(/\[/g)?.length).toBe(1);
  });

  it("leaves out the skills that started and the coding jobs, which only the pages show", async () => {
    const event = { at: NOW - 50_000, deviceId: "d", transcript: "", skill: "ひかる", timings: {} };
    const text = await recentConversation(
      storeOf([
        { ...event, id: 1, route: "skill coding job", skillCodingJobId: "job-1" },
        { ...event, id: 2, route: "skill started", skillCodeId: "0123456789abcdef" },
        { ...event, id: 4, route: "skill ended", skillCodeId: "0123456789abcdef", skillResult: "done", skillMs: 1000 },
        { id: 3, at: NOW - 40_000, route: "POST /v1/ask", deviceId: "d", transcript: "いま なんじ", speech: "さんじ", timings: {} },
      ]),
      "d",
      NOW,
    );
    expect(text.split("\n")).toHaveLength(2);
    expect(text).toContain("いま なんじ");
  });

  it("says when there is nothing", async () => {
    expect(await recentConversation(storeOf([]), "d", NOW)).toBe("直近10分の会話の記録はありません。");
  });

  it("puts in only the newest program, and keeps the text short", async () => {
    const events = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      at: NOW - (40 - i) * 1000,
      route: "GET /v1/live",
      deviceId: "d",
      transcript: `いい${i}`,
      speech: "あ".repeat(100),
      code: `game = ${i}\n${"x".repeat(2000)}`,
      timings: {},
    }));
    const text = await recentConversation(storeOf(events), "d", NOW);
    expect(text).toContain("game = 39");
    expect(text).not.toContain("game = 38");
    expect(text).toContain("（プログラムあり）");
    expect(text.length).toBeLessThan(6100);
  });
});

describe("lastTurns", () => {
  it("tells the last two turns, without listen and ask", async () => {
    const text = await lastTurns(
      storeOf([
        { id: 1, at: NOW - 100_000, route: "GET /v1/live", deviceId: "d", transcript: "こんにちは", speech: "こんにちわ。", timings: {} },
        { id: 2, at: NOW - 60_000, route: "GET /v1/live", deviceId: "d", transcript: "Rubyについて調べられる?", speech: "るびーわ…", timings: {} },
        { id: 3, at: NOW - 50_000, route: "GET /v1/hear", deviceId: "d", transcript: "ぐー", timings: {} },
        { id: 4, at: NOW - 30_000, route: "GET /v1/live", deviceId: "d", transcript: "最新バージョンはいくつ?", speech: "なんの？", timings: {} },
      ]),
      "d",
      NOW,
    );
    expect(text).not.toContain("こんにちは");
    expect(text).toContain("- 60秒前 相手: Rubyについて調べられる? / ぬい: るびーわ…");
    expect(text).toContain("- 30秒前 相手: 最新バージョンはいくつ? / ぬい: なんの？");
    expect(text).not.toContain("ぐー");
  });

  it("tells the mood of the nui, for the next one to follow from", async () => {
    const turn = { id: 1, at: NOW - 30_000, route: "GET /v1/live", deviceId: "d", transcript: "えらいね", speech: "えへへ。", feeling: "うれしい", mood: "ごきげん", timings: {} } as const;
    expect(await lastTurns(storeOf([turn]), "d", NOW)).toContain("相手: えらいね / ぬい（気分: ごきげん）: えへへ。");
  });

  it("is null without turns in the last minutes", async () => {
    const old = [{ id: 1, at: NOW - 600_000, route: "GET /v1/live", deviceId: "d", transcript: "a", timings: {} }];
    expect(await lastTurns(storeOf(old), "d", NOW)).toBeNull();
  });
});

describe("lastTurns, cut off", () => {
  it("tells that a tap cut off the turn, also when it was recorded after", async () => {
    const text = await lastTurns(
      storeOf([
        { id: 1, at: NOW - 30_000, route: "stopped", deviceId: "d", transcript: "", turn: "t1", timings: {} },
        { id: 2, at: NOW - 20_000, route: "GET /v1/live", deviceId: "d", transcript: "おはなしして", speech: "むかしむかし。", turn: "t1", timings: {} },
      ]),
      "d",
      NOW,
    );
    expect(text).toContain("ぬい: むかしむかし。（途中で頭をたたかれてやめた）");
  });
});
