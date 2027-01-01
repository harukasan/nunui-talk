import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NuiEvent } from "../src/models/conversation/event";
import type { Feelings } from "../src/models/conversation/feelings";
import { writeEpisodes } from "../src/models/memory/episodes";
import { NOTHING_FOUND, searchMemory, spellings } from "../src/models/memory/search";
import "./tables";

const NUI = "nui-1";
const at = (time: string) => Date.parse(`${time}:00+09:00`);

type Turn = [person: string, nui: string, more?: Partial<NuiEvent>];
const events = (time: string, turns: Turn[], deviceId: string | null = NUI): NuiEvent[] =>
  turns.map(([transcript, speech, more], i) => ({
    at: at(time) + i * 1000,
    route: "GET /v1/live",
    deviceId,
    transcript,
    speech,
    timings: {},
    ...more,
  }));
const write = (...episodes: NuiEvent[][]) =>
  writeEpisodes(env.DB, episodes.map((events) => ({ id: crypto.randomUUID(), events })));

// The events that are not in D1 yet.
let notMoved: NuiEvent[];
const search = (words: string[], from: string | null = null, to: string | null = null, nui: string | null = NUI) =>
  searchMemory(
    { db: env.DB, notMoved: async () => notMoved.map((event, i) => ({ ...event, id: i + 1, episodeId: null })) },
    nui,
    { words, from, to },
  );

beforeEach(async () => {
  notMoved = [];
  await env.DB.prepare("DELETE FROM episodes").run();
});

describe("spellings", () => {
  it("has the word as people and as the nui write it", () => {
    expect(spellings("ハムスター")).toEqual(["ハムスター", "はむすたー"]);
    expect(spellings("がっこう")).toEqual(["がっこう", "ガッコウ", "がっこー"]);
    expect(spellings(" Ｒｕｂｙ ")).toEqual(["ruby"]);
    expect(spellings("犬")).toEqual(["犬"]);
  });

  it("has nothing for what is in nearly every text", () => {
    expect(spellings("は")).toEqual([]);
    expect(spellings(" ")).toEqual([]);
  });
});

const felt = (feeling: Feelings["feeling"], mood: Feelings["mood"], brightness: number | null): Partial<NuiEvent> => ({
  feeling,
  mood,
  feelingsReading: { version: 2, feeling: {}, mood: {}, brightness, energy: null },
});

describe("how the time was", () => {
  const day = (more: Turn[] = []) => events("2026-12-26T09:00", [
    ["ライブさいこうだった", "いいなあ。", felt("うれしい", "ごきげん", 4.5)],
    ["いま何時？", "くじだよ。", felt("ふつう", "のんびり", 3)],
    ...more,
  ]);
  const HAPPY = [
    "その時期の気持ち（発話から読みとったもの。だれの発話かはわからない）:",
    "相手の気持ち: うれしい1回、ふつう1回",
    "ぬいの気分: ごきげん1回、のんびり1回",
    "いちばん明るかった発話: 2026-12-26（土）09:00 ライブさいこうだった",
  ].join("\n");

  it("comes with the dates, from D1 and from what is not there yet, and counts nothing twice", async () => {
    await write(day());
    expect((await search([], "2026-12-26", "2026-12-26")).endsWith(HAPPY)).toBe(true);
    notMoved = events("2026-12-26T20:00", [
      ["けんかしちゃった", "そっか。", felt("しずんでいる", "しんぱい", 1.6)],
      ["うん", "うん。", felt("しずんでいる", "しんぱい", null)],
    ]);
    const text = await search([], "2026-12-26", "2026-12-26");
    expect(text).toContain("相手の気持ち: しずんでいる2回、うれしい1回、ふつう1回\n");
    expect(text).toMatch(/いちばん暗かった発話: 2026-12-26（土）20:00 けんかしちゃった$/);
    // Of another day.
    expect(await search([], "2026-12-25", "2026-12-25")).toBe(NOTHING_FOUND);
  });

  it("counts an episode once that is just being moved", async () => {
    await writeEpisodes(env.DB, [{ id: "moving", events: day() }]);
    const text = await searchMemory(
      { db: env.DB, notMoved: async () => day().map((event, i) => ({ ...event, id: i + 1, episodeId: "moving" })) },
      NUI,
      { words: [], from: "2026-12-26", to: "2026-12-26" },
    );
    expect(text.endsWith(HAPPY)).toBe(true);
  });

  it("is only of the nui, and does not come without dates or when no feelings were read", async () => {
    await write(day(), events("2026-12-25T09:00", [["ライブ行くよ", "いいね。"]]));
    expect(await search(["ライブ"])).not.toContain("その時期の気持ち");
    expect(await search([], "2026-12-25", "2026-12-25")).not.toContain("その時期の気持ち");
    expect(await search([], "2026-12-26", "2026-12-26", "nui-2")).toBe(NOTHING_FOUND);
  });
});

describe("searching the long-term memory", () => {
  it("finds what was said, with its day and what was said around it", async () => {
    await write(
      events("2024-04-22T16:00", [["うちでハムスター飼い始めたんだ。名前はきなこ", "きなこちゃん、/かわいいね。"]]),
      events("2026-12-20T18:05", [["Rubyってなに？", "ぷろぐらむの/ことばだよ。"]]),
    );
    expect(await search(["ハムスター", "ペット"])).toBe(
      "見つけた記憶（古い順）:\n[2024-04-22（月）16:00]\n相手: うちでハムスター飼い始めたんだ。名前はきなこ\nぬい: きなこちゃん、/かわいいね。",
    );
    expect(await search(["ＲＵＢＹ"])).toContain("Rubyってなに？");
    expect(await search(["ねこ"])).toBe(NOTHING_FOUND);
  });

  it("finds a word that goes over the phrases of the nui's lines", async () => {
    await write(events("2025-03-19T16:00", [["本を読んだよ", "そらとぶ/ゆーびんきょく、/だね。"]]));
    expect(await search(["そらとぶゆうびんきょく"])).toContain("本を読んだよ");
  });

  it("finds a skill by its name, and a program with its code", async () => {
    await write(
      events("2026-12-27T19:06", [["占いやって", "いいよ。", { skill: "ぽんぽんうらない", skillVersion: 1, code: "x" }]]),
      events("2026-09-01T16:00", [["手を振ったら音が鳴るやつ作って", "いいよ。", { code: 'chime("ふりふり")\n' }]]),
    );
    expect(await search(["うらない"])).toContain("（わざ「ぽんぽんうらない」を動かした）");
    expect(await search(["振ったら"])).toContain('プログラム:\nchime("ふりふり")');
    expect(await search(["フリフリ"])).toContain("手を振ったら");
  });

  it("tells the episodes with the most and the rarest words, oldest first", async () => {
    await write(
      ...Array.from({ length: 12 }, (_, i) => events(`2025-01-${10 + i}T16:00`, [[`色の話${i}`, "うん。"]])),
      events("2024-05-18T16:00", [["好きな色は黄色なんだ", "きーろ。"]]),
      events("2026-07-10T16:00", [["好きな色、やっぱり水色に変わった", "みずいろ。"]]),
    );
    const text = await search(["色", "好きな色"]);
    expect(text.indexOf("黄色")).toBeGreaterThan(0);
    expect(text.indexOf("黄色")).toBeLessThan(text.indexOf("水色"));
    // The newest of those that fit less.
    expect(text).toContain("色の話11");
    expect(text).not.toContain("色の話0");
    expect(text.match(/^\[/gm)).toHaveLength(8);
  });

  it("looks only in the days asked for, and tells what else was said then", async () => {
    await write(
      events("2024-07-28T16:00", [["家族で沖縄に行ったよ", "いいなあ。"]]),
      events("2025-07-01T00:00", [["夏休みまだかな", "もーすこし。"]]),
      events("2025-08-05T16:00", [["こんにちは", "こんにちわ。"], ["北海道で馬に乗った", "すごいね。"]]),
      events("2025-08-31T23:59", [["宿題おわった", "やったね。"]]),
      events("2025-09-01T00:00", [["学校はじまった", "がんばれ。"]]),
    );
    expect(await search(["夏休み"], "2025-07-01", "2025-08-31")).toBe(
      [
        "見つけた記憶（古い順）:",
        "[2025-07-01（火）00:00]",
        "相手: 夏休みまだかな",
        "ぬい: もーすこし。",
        "その時期のほかの会話で相手が言ったこと（古い順）:",
        "- 2025-08-05（火）16:00 こんにちは / 北海道で馬に乗った",
        "- 2025-08-31（日）23:59 宿題おわった",
      ].join("\n"),
    );
    const without = await search(["旅行"], "2025-08-01", "2025-08-31");
    expect(without).toMatch(/^その言葉の記憶は見つかりませんでした。\nその時期の/);
    expect(await search([], "2025-08-01", "2025-08-05")).toContain("北海道");
    expect(await search(["夏休み"], "2023-01-01", "2023-12-31")).toBe(NOTHING_FOUND);
    expect(await search(["は"])).toBe("探す言葉か時期を書いてください。");
  });

  it("does not find what another nui heard", async () => {
    await write(events("2025-01-01T16:00", [["ひみつの話", "うん。"]], "nui-2"), events("2025-01-02T16:00", [["ひみつきち", "うん。"]], null));
    expect(await search(["ひみつ"])).toBe(NOTHING_FOUND);
    expect(await search(["ひみつ"], null, null, null)).toContain("ひみつきち");
    expect(await search(["ひみつ"], "2025-01-01", null)).toBe(NOTHING_FOUND);
  });

  it("finds what is not in D1 yet too", async () => {
    await write(events("2026-12-01T16:00", [["占いのやり方教えて", "いいよ。"]]));
    notMoved = [
      ...events("2026-12-27T18:00", [["占いしよう", "いいよ。", { code: "fortune\n" }]]),
      ...events("2026-12-27T19:00", [["べつの話", "うん。"]]),
    ];
    const text = await search(["占い"]);
    expect(text).toContain("[2026-12-01（火）16:00]\n相手: 占いのやり方教えて");
    expect(text).toContain("[2026-12-27（日）18:00]\n相手: 占いしよう\nぬい: いいよ。\nプログラム:\nfortune");
    expect(text).not.toContain("べつの話");
    expect(await search(["占い"], "2026-12-27", "2026-12-27")).toContain("- 2026-12-27（日）19:00 べつの話");
  });

  it("tells an episode once, while it is moved", async () => {
    const moving = events("2026-12-27T18:00", [["占いしよう", "いいよ。"]]);
    await writeEpisodes(env.DB, [{ id: "same", events: moving }]);
    const text = await searchMemory(
      { db: env.DB, notMoved: async () => moving.map((event, i) => ({ ...event, id: i + 1, episodeId: "same" })) },
      NUI,
      { words: ["占い"], from: null, to: null },
    );
    expect(text.match(/占いしよう/g)).toHaveLength(1);
  });

  it("uses one of the two when the other cannot be read, but does not say that nothing was found", async () => {
    await write(events("2026-12-01T16:00", [["占いのやり方教えて", "いいよ。"]]));
    const query = { words: ["占い"], from: null, to: null };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = async () => Promise.reject(new Error("no store"));
    expect(await searchMemory({ db: env.DB, notMoved: broken }, NUI, query)).toContain("占いのやり方");
    const db = { prepare: () => ({ bind: () => ({}) }), batch: async () => Promise.reject(new Error("no D1")) } as unknown as D1Database;
    await expect(searchMemory({ db, notMoved: async () => [] }, NUI, query)).rejects.toThrow("no D1");
    warn.mockRestore();
  });

  it("looks in the days by when each thing was said, also past midnight", async () => {
    const late = events("2026-12-26T23:59", [
      ["まだ起きてるよ", "はやく/ねてね。"],
      ["好きな色は黄色", "きーろだね。", { at: at("2026-12-27T00:01") }],
    ]);
    const check = async () => {
      const text = await search(["黄色"], "2026-12-27", "2026-12-27");
      expect(text).toContain("[2026-12-26（土）23:59]\n相手: まだ起きてるよ");
      expect(text).toContain("[2026-12-27（日）00:01]\n相手: 好きな色は黄色");
      expect(await search(["黄色"], "2026-12-26", "2026-12-26")).not.toContain("黄色");
      expect(await search([], "2026-12-27", "2026-12-27")).toMatch(/\n- 2026-12-27（日）00:01 好きな色は黄色$/);
    };
    await write(late);
    await check();
    await env.DB.prepare("DELETE FROM episodes").run();
    notMoved = late;
    await check();
  });

  it("shows the part of a long text where the word is", async () => {
    const long = `${"きょうは/いい天気。".repeat(60)}好きな色は/黄色なんだ${"。おわり".repeat(60)}`;
    await write(events("2026-12-01T16:00", [[long, long]]));
    const text = await search(["色は黄色"]);
    expect(text.match(/好きな色は\/黄色なんだ/g)).toHaveLength(2);
    expect(text.length).toBeLessThan(500);
  });

  it("gives the program that belongs to what was found", async () => {
    await write(
      events("2026-12-01T16:00", [
        ["赤く光って", "いいよ。", { code: "led\n" }],
        ["占いを作って", "いいよ。", { code: "fortune\n" }],
        ["", "", { route: "code say", said: ["だいきち"] }],
        ["やったー", "", { route: "GET /v1/hear" }],
        ["青く光って", "いいよ。", { code: "blue\n" }],
      ]),
    );
    for (const word of ["占い", "だいきち", "やったー", "fortune"]) {
      const text = await search([word]);
      expect(text, word).toContain("プログラム:\nfortune");
      expect(text.match(/プログラム:/g), word).toHaveLength(1);
    }
    expect(await search(["赤く"])).toContain("プログラム:\nled");
  });

  it("shows a part of a long episode, and stays short", async () => {
    const long = (day: number) =>
      events(
        `2026-11-${day}T16:00`,
        Array.from({ length: 40 }, (_, i): Turn => [i === 20 ? "恐竜の話" : `はなし${i}`, "あ".repeat(500), { code: "x".repeat(3000) }]),
      );
    await write(...Array.from({ length: 10 }, (_, i) => long(10 + i)));
    const text = await search(["恐竜"], "2026-11-01", "2026-11-30");
    expect(text).toContain("…\nぬい: ");
    expect(text).toContain("恐竜の話");
    expect(text).not.toContain("はなし3\n");
    expect(text.match(/プログラム:/g)).toHaveLength(1);
    expect(text.length).toBeLessThan(8200);
  });
});
