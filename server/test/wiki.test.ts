import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { WikiCall, WikiInput, WikiModel } from "../src/clients/openai/wiki";
import { wikiTools } from "../src/jobs/wiki/tools";
import { writeWiki } from "../src/jobs/wiki/pass";
import type { NuiEvent } from "../src/models/conversation/event";
import { deleteEpisodes, writeEpisodes } from "../src/models/memory/episodes";
import { People } from "../src/models/speaker-identification/people";
import type { Deps } from "../src/deps";
import { handle } from "../src/index";
import { startWiki } from "../src/jobs/wiki/workflow";
import { WikiDraft } from "../src/models/wiki/draft";
import { NuiWiki } from "../src/models/wiki/nui-wiki";
import { nuisWithNews, WikiRecords } from "../src/models/wiki/records";
import { linesWithoutSource, linksIn, numbersIn, sourcesIn, tidied } from "../src/models/wiki/page";
import { changedLines, wikiHtml } from "../src/views/wiki";
import "./tables";

const DAY = 24 * 60 * 60_000;
// Four in the afternoon of 2026-08-25 in Japan.
const START = Date.UTC(2026, 7, 25, 7);

const event = (at: number, transcript: string, more: Partial<NuiEvent> = {}): NuiEvent => ({
  at,
  route: "GET /v1/live",
  deviceId: "nui-1",
  transcript,
  timings: {},
  ...more,
});
const talked = (...events: NuiEvent[][]) => writeEpisodes(env.DB, events.map((some) => ({ id: crypto.randomUUID(), events: some })));

// A model that calls the tools of its script, a list for each turn. Each list may
// come from what the turn was given.
type Call = [name: string, args?: object];
type Script = (Call[] | ((input: string) => Call[]))[];
class Scripted implements WikiModel {
  // What each turn was given: a text, or what the calls returned.
  readonly inputs: string[] = [];
  constructor(private readonly script: Script) {}
  async turn(_: string | null, input: WikiInput) {
    const text = "text" in input ? input.text : input.outputs.map(({ output }) => output).join("\n");
    this.inputs.push(text);
    const next = this.script.shift();
    if (!next) throw new Error("the script is over");
    const calls: WikiCall[] = (typeof next === "function" ? next(text) : next).map(([name, args = {}], i) => ({ id: `c${i}`, name, arguments: JSON.stringify(args) }));
    return { id: "r", calls, usd: 0.1 };
  }
}
const write = (model: WikiModel, { maxUsd = 10, nui = "nui-1" as string | null } = {}) =>
  writeWiki(nui, maxUsd, { db: env.DB, model: () => model, now: () => START + DAY });

const page = (directory: string, title: string, body: string, names: string[] = []): Call => ["create_page", { directory, title, summary: `${title}のこと`, names, body }];
// The number that the text gives to the episode with the words.
const numberOf = (text: string, words: string) =>
  Number(/\[会話(\d+)\]/.exec(text.split("\n## ").find((part) => part.includes(words))!.slice(0, 60))![1]);

const wiki = new NuiWiki(env.DB, "nui-1");
const bodies = async (title: string) =>
  (
    await env.DB.prepare("SELECT v.body FROM wiki_pages AS p JOIN wiki_page_versions AS v ON v.page_id = p.id WHERE p.title = ? ORDER BY v.number")
      .bind(title)
      .all<{ body: string }>()
  ).results.map(({ body }) => body);
const count = (table: string) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>("n");

beforeEach(async () => {
  await env.DB.batch(
    ["episodes", "wiki_pages", "skill_coding_jobs", "speaker_identification_people"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
});

describe("the text of a page", () => {
  it("names its sources and links", () => {
    const body = "# いま\n\n- [[きなこ]]を飼っている[会話2][会話13]\n- 満月は29.5日ごと（https://example.com/moon）[わざづくり3]\n- 出典なし";
    expect([...sourcesIn(body)]).toEqual(["[会話2]", "[会話13]", "https://example.com/moon", "[わざづくり3]"]);
    expect([numbersIn(body, "会話"), numbersIn(body, "わざづくり")]).toEqual([[2, 13], [3]]);
    expect([...linksIn(body)]).toEqual(["きなこ"]);
    expect(linesWithoutSource(body)).toEqual(["- 出典なし"]);
  });

  it("has no blank lines inside a list", () => {
    expect(tidied("はじめ\n\n## いま\n\n- 一\n\n- 二\n- 三\n\n\n- 四\n\n## これまで\n\n- 五\n")).toBe(
      "はじめ\n\n## いま\n\n- 一\n- 二\n- 三\n- 四\n\n## これまで\n\n- 五",
    );
  });
});

describe("the tools", () => {
  it("are strict, and look into the talks only with the talks", () => {
    const tools = wikiTools({ talks: true });
    expect(tools.every(({ strict, parameters }) => strict && parameters!.additionalProperties === false)).toBe(true);
    expect(tools.map(({ name }) => name)).toContain("find_talks");
    expect(wikiTools({ talks: false }).map(({ name }) => name)).not.toContain("find_talks");
  });
});

describe("the Wiki", () => {
  it("is written from the talks that are new, and then tidied", async () => {
    const hinata = (await new People(env.DB).add("ひなた"))!;
    await talked([
      event(START, "ハムスターのきなこを飼ってるよ", { speech: "きなこちゃん、/かわいい。", voiceScores: [{ personId: hinata, score: 0.9 }] }),
      event(START + 1, "だれでしょう", { skill: "うらない", skillVersion: 1 }),
    ]);
    const model = new Scripted([
      (text) => {
        const n = numberOf(text, "ハムスター");
        return [
          page("ひと", "ひなたさん", `- [[きなこ]]を飼っている[会話${n}]`),
          page("ひと", "きなこ", `ひなたさんのハムスター[会話${n}]`, ["ハムスター"]),
          page("スケジュール", "2026-08-25", `- きなこの話をした[会話${n}]`),
        ];
      },
      [["done"]],
      // The tidying.
      [["done"]],
    ]);
    expect(await write(model)).toEqual({ usd: expect.closeTo(0.3), episodes: 1, codingJobs: 0, more: false });
    expect(model.inputs[0]).toContain("この日のものが要ります: 2026-08-25");
    expect(model.inputs[0]).toMatch(
      /## \[会話\d+\] 2026-08-25（火）16:00\n相手（ひなた）: ハムスターのきなこを飼ってるよ\nぬい: きなこちゃん、かわいい。\n相手（だれかはわからない）: だれでしょう\n（わざ「うらない」を動かした）/,
    );
    expect(model.inputs[2]).toMatch(/## ひなたさん\n\n（本文は\d+文字）\n\n- \[\[きなこ\]\]を飼っている/);
    expect(model.inputs[2]).not.toContain("## 2026-08-25");
    expect((await wiki.list(["topic", "schedule"])).map(({ title }) => title).sort()).toEqual(["2026-08-25", "きなこ", "ひなたさん"]);
    expect(await wiki.find("ハムスター")).toMatchObject({ title: "きなこ", kind: "topic", number: 1, names: ["ハムスター"] });
    expect(await count("wiki_page_episodes")).toBe(3);

    // Nothing is new.
    expect(await write(new Scripted([]))).toMatchObject({ usd: 0, episodes: 0 });
  });

  it("tells what breaks the rules, and keeps nothing until it is right", async () => {
    await talked([event(START, "スイミング始めた")], [event(START + DAY, "スイミングやめた")]);
    let n = 0;
    const model = new Scripted([
      (text) => {
        n = numberOf(text, "始めた");
        return [
          page("しらべたこと/習い事", "スイミング", "- 習っている"),
          page("しらべたこと/習い事", "スイミング", "- 習っている[会話99999]"),
          page("しらべたこと/習い事", "スイミング", `- ${"あ".repeat(6000)}[会話${n}]`),
          page("しらべたこと/a/b/c", "スイミング", `- 習っている[会話${n}]`),
          page("しらべたこと//a", "スイミング", `- 習っている[会話${n}]`),
          page("ひと", "スイ\nミング", `- 習っている[会話${n}]`),
          ["edit_page", { title: "スイミング", old: "", new: "a" }],
          ["fly"],
          ["edit_page", { title: 1 }],
        ];
      },
      () => [
        page("しらべたこと/習い事", "スイミング", `- [[プール]]で習っている[会話${n}]\n- 習っている[会話${n + 1}]`),
        page("しらべたこと/習い事", "スイミング", `- 習っている[会話${n}]`),
        ["edit_page", { title: "スイミング", old: "習っている", new: "a" }],
        page("スケジュール", "2026-08-25", `- 始めた[会話${n}]`),
        ["done"],
      ],
      () => [
        ["edit_page", { title: "スイミング", old: "[[プール]]", new: "プール" }],
        page("スケジュール", "2026-08-26", `- やめた[会話${n + 1}]`),
        // A plan, on the day it is for.
        page("スケジュール", "2027-01-03", `- 習い事がある予定[会話${n + 1}]`),
        ["done"],
      ],
      [["done"]],
    ]);
    await write(model);
    const [first, second] = [model.inputs[1].split("\nエラー: "), model.inputs[2]];
    expect(first).toEqual([
      "エラー: 出典のない行があります。\n- 習っている",
      "渡していない出典があります: [会話99999]",
      expect.stringContaining("ページを分けてください"),
      expect.stringContaining("「しらべたこと/a/b/c」は使えません。"),
      expect.stringContaining("「しらべたこと//a」は使えません。"),
      "題名は、改行と[]のない40文字までの1行にします。\n説明は、改行と[]のない80文字までの1行にします。",
      "「スイミング」というページはありません。",
      "fly というツールはありません。",
      "引数の形がちがいます。",
    ]);
    expect(second).toContain("もう「スイミング」のページにあります");
    expect(second).toContain("old が、ページに2か所あります");
    expect(second).toContain("[[プール]]は、どのページの題名でも別の呼び名でもありません。");
    expect(second).toContain("2026-08-26のスケジュールがありません。");
    expect(await bodies("スイミング")).toEqual([`- プールで習っている[会話${n}]\n- 習っている[会話${n + 1}]`]);
    expect((await wiki.find("2027-01-03"))?.directory).toBe("スケジュール/2027");
  });

  it("keeps the sources of a page when it changes or is merged, and the version before", async () => {
    await talked([event(START, "スイミング始めた")], [event(START + 1, "すいみんぐ、たのしい")]);
    const numbers: number[] = [];
    await write(
      new Scripted([
        (text) => {
          numbers.push(numberOf(text, "始めた"), numberOf(text, "たのしい"));
          const [a, b] = numbers;
          return [
            page("しらべたこと/習い事", "スイミング", `- 始めた[会話${a}]`),
            page("しらべたこと/習い事", "すいみんぐ", `- たのしい[会話${b}]`, ["水泳"]),
            page("スケジュール", "2026-08-25", `- 話した[会話${a}][会話${b}]`),
            ["done"],
          ];
        },
        [["done"]],
      ]),
    );
    const [a, b] = numbers;
    await talked([event(START + DAY, "スイミングやめた")]);
    const model = new Scripted([
      (text) => [
        page("スケジュール", "2026-08-26", `- やめた[会話${numberOf(text, "やめた")}]`),
        ["edit_page", { title: "スイミング", old: `- 始めた[会話${a}]`, new: `- やめた[会話${numberOf(text, "やめた")}]` }],
        ["done"],
      ],
      [["edit_page", { title: "スイミング", old: "", new: `- 前に始めた[会話${a}]` }], ["done"]],
      // The tidying.
      [["read_pages", { titles: ["水泳", "ない"] }], ["merge_pages", { from: "水泳", into: "スイミング" }], ["done"]],
      (text) => {
        expect(text).toContain("# すいみんぐ");
        expect(text).toContain("「ない」というページはありません。");
        expect(text).toContain(`消した内容を戻してください: [会話${b}]`);
        return [
          ["edit_page", { title: "すいみんぐ", old: "", new: `- たのしい[会話${b}]` }],
          ["describe_page", { title: "スイミング", new_title: "およぐこと", summary: "水泳のこと", names: ["すいみんぐ", "水泳"] }],
          ["done"],
        ];
      },
    ]);
    await write(model);
    expect(model.inputs[1]).toContain(`消した内容を戻してください: [会話${a}]`);
    expect(await wiki.find("水泳")).toMatchObject({ title: "およぐこと", names: expect.arrayContaining(["すいみんぐ", "スイミング", "水泳"]), number: 3 });
    expect((await wiki.list(["topic"])).map(({ title }) => title)).toEqual(["およぐこと"]);
    expect(await bodies("およぐこと")).toHaveLength(3);
  });

  it("takes a page by its title before the other names of one that was read", async () => {
    await talked([event(START, "ピアノ")]);
    await write(
      new Scripted([
        (text) => {
          const source = `[会話${numberOf(text, "ピアノ")}]`;
          return [page("しらべたこと/習い事", "ピアノ", `- ひく${source}`), page("しらべたこと/習い事", "習い事", `- いろいろ${source}`, ["ピアノ"]), page("スケジュール", "2026-08-25", `- 話${source}`), ["done"]];
        },
        [["done"]],
      ]),
    );
    const draft = await WikiDraft.open(wiki, ["topic"]);
    expect((await draft.find("習い事"))?.names).toEqual(["ピアノ"]);
    expect((await draft.find("ピアノ"))?.title).toBe("ピアノ");
  });

  it("still has its sources when a talk is written to D1 again", async () => {
    const episode = { id: crypto.randomUUID(), events: [event(START, "やあ")] };
    await writeEpisodes(env.DB, [episode]);
    await write(new Scripted([(text) => [page("スケジュール", "2026-08-25", `- あいさつした[会話${numberOf(text, "やあ")}]`), ["done"]]]));
    await writeEpisodes(env.DB, [episode]);
    expect([await count("episodes"), await count("utterances"), await count("wiki_page_episodes")]).toEqual([1, 1, 1]);
    expect(await write(new Scripted([]))).toMatchObject({ episodes: 0 });
    // Nothing of it is to be remembered now.
    await writeEpisodes(env.DB, [{ ...episode, events: [event(START, "")] }]);
    expect(await count("episodes")).toBe(0);
  });

  it("does not drop a name that another page links by", async () => {
    const source = "https://example.com/a";
    const looked = (title: string, names: string[], body: string) => ({ kind: "research" as const, directory: "しらべたこと/天文", title, summary: title, names, body: `- ${body}（${source}）` });
    await wiki.save({ created: [looked("スイミング", ["水泳", "およぎ"], "泳ぐ"), looked("プール", [], "[[水泳]]をする")], changed: [], moved: [], deleted: [] }, {}, START);
    const draft = await WikiDraft.open(wiki, ["research"]);
    await draft.describe("スイミング", { title: "スイミング", summary: "泳ぐこと", names: [] });
    expect(await draft.problems([])).toEqual([expect.stringContaining("「水泳」という呼び名をなくすと、「プール」のリンクが切れます。")]);
    await draft.edit("プール", "[[水泳]]", "[[スイミング]]");
    expect(await draft.problems([])).toEqual([]);
  });

  it("keeps a page that another wrote to while it was merged", async () => {
    const source = "https://example.com/a";
    const looked = (title: string) => ({ kind: "research" as const, directory: "しらべたこと/天文", title, summary: title, names: [], body: `- ${title}（${source}）` });
    await wiki.save({ created: [looked("一"), looked("二")], changed: [], moved: [], deleted: [] }, {}, START);
    const draft = await WikiDraft.open(wiki, ["research"]);
    await draft.merge("二", "一");
    await wiki.save({ created: [], changed: [{ ...(await wiki.find("二"))!, body: `- 新しい（${source}）` }], moved: [], deleted: [] }, {}, START);
    await expect(draft.save({}, START)).rejects.toThrow("UNIQUE");
    expect(await bodies("二")).toHaveLength(2);
    expect(await bodies("一")).toHaveLength(1);

    const again = await WikiDraft.open(wiki, ["research"]);
    await again.merge("二", "一");
    await again.save({}, START);
    expect(await count("wiki_pages")).toBe(1);
  });

  it("finds the talk with the most of the words first, when not all fit", async () => {
    const long = (at: number, words: string) => Array.from({ length: 18 }, (_, i) => event(at + i, `${words}${"あ".repeat(1000)}`));
    await talked(long(START, "すいえいとピアノ"), long(START + DAY, "すいえい"));
    const records = new WikiRecords(env.DB, "nui-1");
    await records.nextEpisodes();
    expect((await records.findEpisodes(["すいえい", "ピアノ"]))?.days).toEqual(["2026-08-25"]);
    expect((await records.findEpisodes(["すいえい"]))?.days).toEqual(["2026-08-26"]);
  });

  it("moves pages and directories, without another version or a broken link", async () => {
    await talked([event(START, "ピアノとスイミング")], [event(START + 400 * DAY, "きなこ")]);
    const model = new Scripted([
      (text) => {
        const [a, b] = [`[会話${numberOf(text, "ピアノ")}]`, `[会話${numberOf(text, "きなこ")}]`];
        return [
          page("しらべたこと/もの", "ピアノ", `- ひく${a}`),
          page("しらべたこと/もの", "スイミング", `- [[ピアノ]]も${a}`),
          page("しらべたこと/もの/ペット", "きなこ", `- いる${b}`),
          page("スケジュール/8月", "2026-08-25", `- 話${a}`),
          page("スケジュール/2027", "2027-09-29", `- 話${b}`),
          ["done"],
        ];
      },
      // The tidying.
      [
        ["move_page", { title: "ピアノ", directory: "しらべたこと/もの/習い事" }],
        ["move_page", { title: "スイミング", directory: "しらべたこと/もの/習い事" }],
        ["edit_page", { title: "スイミング", old: "も", new: "と" }],
        ["move_directory", { from: "しらべたこと/もの", to: "しらべたこと/くらし" }],
        ["move_directory", { from: "しらべたこと/くらし/ペット", to: "ひと/ペット" }],
        ["move_directory", { from: "しらべたこと/もの", to: "ひと/ない" }],
        ["move_directory", { from: "しらべたこと/くらし", to: "しらべたこと/b/c" }],
        ["move_directory", { from: "しらべたこと/くらし", to: "くらし" }],
        ["move_page", { title: "ピアノ", directory: "" }],
        ["move_page", { title: "2026-08-25", directory: "スケジュール/夏" }],
        ["move_directory", { from: "スケジュール", to: "予定" }],
        ["describe_page", { title: "ピアノ", new_title: "2026-01-01", summary: "a", names: [] }],
        ["read_pages", { titles: ["ピアノ"] }],
      ],
      [["done"]],
    ]);
    await write(model);
    expect(model.inputs[1]).toMatch(/## ピアノ\n\n（本文は\d+文字）\n\n- ひく/);
    expect(model.inputs[1]).toContain(
      "# いまあるページ\n\nしらべたこと/もの/\n- [[スイミング]]: スイミングのこと\n- [[ピアノ]]: ピアノのこと\n\nしらべたこと/もの/ペット/\n- [[きなこ]]: きなこのこと\n\nスケジュール/2026/\n- スケジュール1ページ。題名は日付\n\nスケジュール/2027/\n- スケジュール1ページ。題名は日付",
    );
    expect(model.inputs[2].split("\n").filter((line) => line !== "できました。")).toEqual([
      "3ページを移しました。",
      "1ページを移しました。",
      "エラー: 「しらべたこと/もの」というディレクトリはありません。",
      expect.stringContaining("「しらべたこと/b/c/習い事」は使えません。"),
      "エラー: 「くらし/習い事」は使えません。いちばん上は、ひと、しらべたことのどれかにします。",
      expect.stringContaining("「」は使えません。"),
      expect.stringContaining("移せません。"),
      expect.stringContaining("移せません。"),
      expect.stringContaining("ほかのページの題名は、日付にできません。"),
      "# ピアノ",
      "（しらべたこと/くらし/習い事/ にある。ピアノのこと）",
      "",
      expect.stringContaining("- ひく"),
    ]);
    expect((await wiki.list(["topic"])).map(({ directory, title }) => `${directory}/${title}`)).toEqual(["しらべたこと/くらし/習い事/スイミング", "しらべたこと/くらし/習い事/ピアノ", "ひと/ペット/きなこ"]);
    expect([(await bodies("ピアノ")).length, (await bodies("スイミング")).length, (await bodies("きなこ")).length]).toEqual([1, 2, 1]);
    expect((await wiki.list(["schedule"])).map(({ kind }) => kind)).toEqual(["schedule", "schedule"]);
  });

  it("finds an older talk, which the pages may name then", async () => {
    await talked([event(START, "すきな色は黄色")]);
    await write(new Scripted([(text) => [page("スケジュール", "2026-08-25", `- 色の話[会話${numberOf(text, "黄色")}]`), ["done"]]]));
    await talked([event(START + DAY, "すきな色は水色")]);
    await write(
      new Scripted([
        [["find_talks", { words: ["色", "黄"] }], ["find_talks", { words: ["ない言葉"] }]],
        (text) => {
          expect(text).toMatch(/\[会話\d+\][^]*黄色[^]*\[会話\d+\][^]*水色[^]*\n見つかりませんでした。/);
          return [page("スケジュール", "2026-08-26", `- 黄色[会話${numberOf(`\n${text}`, "黄色")}]から水色[会話${numberOf(`\n${text}`, "水色")}]`), ["done"]];
        },
      ]),
    );
    expect(await bodies("2026-08-26")).toHaveLength(1);
  });

  it("reads the same again when a pass failed, and stops at the cost", async () => {
    await talked(...Array.from({ length: 21 }, (_, i) => [event(START + i, `はなし${i}。`)]));
    await expect(write(new Scripted([[]]))).rejects.toThrow("the script is over");
    await expect(write(new Scripted(Array.from({ length: 40 }, () => [])))).rejects.toThrow("not done after 40 turns");
    expect(await count("wiki_pages")).toBe(0);
    const schedule = (text: string): Call[] => [page("スケジュール", "2026-08-25", `- すこし話した[会話${numberOf(text, "はなし0。")}]`), ["done"]];
    expect(await write(new Scripted([schedule]), { maxUsd: 0.1 })).toEqual({ usd: 0.1, episodes: 20, codingJobs: 0, more: true });
    expect(await nuisWithNews(env.DB)).toEqual(["nui-1"]);
    expect(await write(new Scripted([[["done"]]]))).toMatchObject({ episodes: 1, more: false });
    expect(await nuisWithNews(env.DB)).toEqual([]);
  });

  it("runs each pass as a step, and goes on from what the steps before returned", async () => {
    await talked([event(START, "きなこを飼ってるよ")]);
    const script = new Scripted([
      (text) => [page("ひと", "きなこ", `ハムスター[会話${numberOf(text, "きなこ")}]`), page("スケジュール", "2026-08-25", `- きなこ[会話${numberOf(text, "きなこ")}]`), ["done"]],
      [["done"]],
    ]);
    const results = new Map<string, unknown>();
    // As a Workflow does: what a step returned is kept as JSON, and given again.
    const step = async (name: string, run: () => Promise<unknown>) => {
      if (!results.has(name)) results.set(name, JSON.parse(JSON.stringify(await run())));
      return results.get(name);
    };
    const night = () => writeWiki("nui-1", 10, { db: env.DB, model: () => script, now: () => START + DAY, step: step as never });
    const result = await night();
    expect([...results.keys()]).toEqual(["talks-1", "talks-2", "notes-1", "tidy-1", "tidy-2"]);
    expect(script.inputs[1]).toContain("## きなこ");
    expect(await night()).toEqual(result);
    expect(script.inputs).toHaveLength(2);
  });

  it("is started once a night", async () => {
    const created: string[] = [];
    let down = false;
    const WIKI_WORKFLOW = {
      create: async ({ id }: { id: string }) => {
        if (down) throw new Error("down");
        if (created.includes(id)) throw new Error("already exists");
        created.push(id);
      },
      get: async (id: string) => {
        if (!created.includes(id)) throw new Error("not found");
        return {};
      },
    } as unknown as Env["WIKI_WORKFLOW"];
    const at = Date.UTC(2026, 7, 25, 19);
    await startWiki({ ...env, WIKI_WORKFLOW }, at);
    await startWiki({ ...env, WIKI_WORKFLOW }, at);
    expect(created).toEqual(["night-2026-08-25"]);
    down = true;
    await expect(startWiki({ ...env, WIKI_WORKFLOW }, at + DAY)).rejects.toThrow("down");
  });

  it("tidies the next time what the cost or a failure left", async () => {
    await talked([event(START, "ピアノ")]);
    const talk = (text: string): Call[] => {
      const source = `[会話${numberOf(text, "ピアノ")}]`;
      return [page("しらべたこと/習い事", "ピアノ", `- ひく${source}`), page("スケジュール", "2026-08-25", `- 話${source}`), ["done"]];
    };
    expect(await write(new Scripted([talk]), { maxUsd: 0.1 })).toMatchObject({ episodes: 1, more: true });
    expect(await nuisWithNews(env.DB)).toEqual(["nui-1"]);
    await expect(write(new Scripted([[["move_page", { title: "ピアノ", directory: "しらべたこと/くらし" }]]]))).rejects.toThrow("the script is over");
    const model = new Scripted([[["move_page", { title: "ピアノ", directory: "しらべたこと/くらし" }], ["done"]]]);
    expect(await write(model)).toMatchObject({ episodes: 0, more: false });
    expect(model.inputs[0]).toMatch(/## ピアノ\n\n（本文は\d+文字）\n\n- ひく/);
    expect(model.inputs[0]).not.toContain("## 2026-08-25");
    expect((await wiki.find("ピアノ"))?.directory).toBe("しらべたこと/くらし");
    expect(await write(new Scripted([]))).toMatchObject({ usd: 0, more: false });

    // One that another wrote to since it was read still waits.
    const { id, number, ...kept } = (await wiki.find("ピアノ"))!;
    await wiki.save({ created: [], changed: [{ ...kept, id, number }], moved: [], deleted: [] }, { episodes: [] }, START);
    await wiki.save({ created: [], changed: [], moved: [], deleted: [] }, { tidied: [{ id, number }] }, START);
    expect(await wiki.untidied()).toHaveLength(1);
    await wiki.save({ created: [], changed: [], moved: [], deleted: [] }, { tidied: [{ id, number: number + 1 }] }, START);
    expect(await wiki.untidied()).toEqual([]);
  });

  it("tells where the next day begins in a talk past midnight, and wants the schedule of both", async () => {
    await talked([event(START, "よるのはなし"), event(START + 8 * 60 * 60_000 + 5 * 60_000, "きょうは水ようび")]);
    const model = new Scripted([
      (text) => {
        const source = `[会話${numberOf(text, "よるの")}]`;
        return [page("スケジュール", "2026-08-25", `- 話${source}`), ["done"]];
      },
      () => [page("スケジュール", "2026-08-26", `- 話${/\[会話\d+\]/.exec(model.inputs[0])![0]}`), ["done"]],
    ]);
    await write(model);
    expect(model.inputs[0]).toContain("この日のものが要ります: 2026-08-25、2026-08-26");
    expect(model.inputs[0]).toMatch(/よるのはなし\n（ここから 2026-08-26（水）00:05）\n相手（だれかはわからない）: きょうは水ようび/);
    expect(model.inputs[1]).toContain("2026-08-26のスケジュールがありません。");
  });

  it("is written from the notes of the jobs that ended, apart from the talks", async () => {
    const job = (id: string, nuiId: string, state: string, endedAt: number | null, notes: string) => [
      env.DB.prepare("INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at, ended_at) VALUES (?, ?, 'create', ?, ?, 'ひみつの頼み', 1, ?)").bind(id, nuiId, state, `わざ${id}`, endedAt),
      env.DB.prepare("INSERT INTO skill_coding_job_files (skill_coding_job_id, path, content, updated_at) VALUES (?, 'notes.md', ?, 1)").bind(id, notes),
    ];
    await env.DB.batch([
      ...job("a", "", "done", START, "満月は29.5日ごと https://example.com/moon"),
      ...job("b", "", "failed", START + 1, "新月のこと"),
      ...job("c", "", "running", null, "まだ"),
      ...job("d", "", "done", START, " "),
      ...job("e", "nui-1", "done", START, "ほかのぬい"),
    ]);
    const model = new Scripted([
      (text) => {
        expect(text).toMatch(/## \[わざづくり\d+\] 2026-08-25（火）16:00 わざ「わざa」\n満月[^]*わざ「わざb」（わざはできなかった）\n新月/);
        expect(text).not.toMatch(/まだ$|ほかのぬい|ひみつの頼み/);
        const n = /\[わざづくり(\d+)\]/.exec(text)![1];
        return [
          page("しらべたこと/天文", "月の満ち欠け", `- 29.5日ごと（https://example.com/moon）\n- わざ「わざa」で使った[わざづくり${n}]`),
          ["done"],
        ];
      },
    ]);
    expect(await write(model, { nui: null })).toMatchObject({ episodes: 0, codingJobs: 2 });
    expect(await count("wiki_pages")).toBe(1);
    expect(await count("wiki_page_coding_jobs")).toBe(1);

    // What was looked up stays when the talks are deleted.
    await talked([event(START, "やあ")]);
    await write(new Scripted([(text) => [page("スケジュール", "2026-08-25", `- あいさつした[会話${numberOf(text, "やあ")}]`), ["done"]], [["done"]]]));
    expect(await count("wiki_pages")).toBe(2);
    await deleteEpisodes(env.DB);
    expect((await env.DB.prepare("SELECT title FROM wiki_pages").all()).results).toEqual([{ title: "月の満ち欠け" }]);
    expect([await count("wiki_episodes"), await count("wiki_page_episodes"), await count("wiki_page_versions")]).toEqual([0, 0, 1]);
  });
});

describe("the Wiki on the dashboard", () => {
  const get = async (path: string, query: Record<string, string> = {}) =>
    handle(new Request(`http://nui.test/dashboard/wiki${path}?${new URLSearchParams(query).toString()}`), { ...env, REQUIRE_ACCESS: "false" }, {} as Deps);
  const read = async (path: string, query: Record<string, string> = {}) => (await get(path, { nui: "nui-1", ...query })).json<Record<string, unknown>>();

  it("makes the sources buttons and the links pages, and runs nothing of the text", () => {
    const html = wikiHtml("## いま\n\n- [[きなこ]]を飼っている[会話2][会話13]\n- 29.5日（[月](https://example.com/moon)）[わざづくり3]\n- <b>[[<i>]]</b>");
    expect(html).toContain(`<a href="#${encodeURIComponent("きなこ")}">きなこ</a>を飼っている<button type="button" class="source" data-of="talk" data-number="2"`);
    expect(html).toContain('data-of="talk" data-number="13"');
    expect(html).toContain('data-of="notes" data-number="3"');
    expect(html).toContain('<a href="https://example.com/moon" target="_blank"');
    expect(html).toContain("&lt;b&gt;");
    expect(html).not.toMatch(/<[bi]>/);
  });

  it("tells the lines that came and went", () => {
    expect(changedLines("一\n\n二\n三", "一\n三\n四")).toEqual({ added: ["四"], removed: ["二"] });
  });

  it("gives the pages, their versions and what they are from, only of the nui that is asked", async () => {
    const hinata = (await new People(env.DB).add("ひなた"))!;
    await talked([event(START, "きなこを飼ってるよ", { speech: "かわいい/ね。", voiceScores: [{ personId: hinata, score: 0.9 }] })]);
    let n = 0;
    await write(
      new Scripted([
        (text) => {
          n = numberOf(text, "きなこ");
          return [
            page("ひと", "きなこ", `ハムスター[会話${n}]`, ["ハムちゃん"]),
            page("ひと/家族", "ひなたさん", `- [[ハムちゃん]]を飼っている[会話${n}]`),
            page("スケジュール", "2026-08-25", `- [[きなこ]]の話[会話${n}]`),
            ["done"],
          ];
        },
        [["edit_page", { title: "きなこ", old: "ハムスター", new: "かわいいハムスター" }], ["done"]],
      ]),
    );
    const all = (await read("/pages")) as { nuis: string[]; pages: { title: string }[] };
    expect(all.nuis).toEqual(["nui-1"]);
    expect(all.pages.map(({ title }) => title)).toEqual(["2026-08-25", "きなこ", "ひなたさん"]);
    expect(((await read("/pages", { q: "飼って" })) as typeof all).pages).toEqual([expect.objectContaining({ title: "ひなたさん", kind: "topic", directory: "ひと/家族", updatedAt: START + DAY })]);
    expect(((await read("/pages", { q: "ひと/家" })) as typeof all).pages).toHaveLength(1);
    expect(await read("/page", { title: "ハムちゃん" })).toMatchObject({
      directory: "ひと",
      title: "きなこ",
      html: expect.stringContaining("かわいいハムスター"),
      linkedFrom: ["2026-08-25", "ひなたさん"],
      versions: [{ number: 2, writtenBy: "nui" }, { number: 1 }],
    });
    expect(await read("/version", { title: "きなこ", number: "2" })).toEqual({ added: [`かわいいハムスター[会話${n}]`], removed: [`ハムスター[会話${n}]`] });
    expect(await read("/talk", { number: String(n) })).toEqual({
      at: START,
      items: [
        { kind: "person", text: "きなこを飼ってるよ", name: "ひなた" },
        { kind: "nui", text: "かわいいね。", name: null },
      ],
    });

    for (const [path, query] of [
      ["/page", { title: "きなこ" }],
      ["/version", { title: "きなこ", number: "1" }],
      ["/talk", { number: String(n) }],
    ] as const) {
      expect((await get(path, { ...query, nui: "nui-2" })).status).toBe(404);
    }
    expect((await get("/talk", { nui: "nui-1", number: "x" })).status).toBe(400);
    expect((await get("")).headers.get("content-type")).toContain("text/html");
  });

  it("gives the notes of a skill", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO skill_coding_jobs (id, nui_id, kind, state, name, request, created_at, ended_at) VALUES ('w', '', 'create', 'failed', 'まんげつ', '', 1, ?)").bind(START),
      env.DB.prepare("INSERT INTO skill_coding_job_files (skill_coding_job_id, path, content, updated_at) VALUES ('w', 'notes.md', '**29.5日**', 1)"),
    ]);
    let n = "";
    await write(new Scripted([(text) => ((n = /\[わざづくり(\d+)\]/.exec(text)![1]), [["done"]])]), { nui: null });
    expect(await (await get("/notes", { number: n })).json()).toEqual({ name: "まんげつ", state: "failed", at: START, html: "<p><strong>29.5日</strong></p>\n" });
  });
});
