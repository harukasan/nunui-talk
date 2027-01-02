import type { WikiCall, WikiInput, WikiModel } from "../../clients/openai/wiki";
import { WikiDraft } from "../../models/wiki/draft";
import { NuiWiki, type WikiRead } from "../../models/wiki/nui-wiki";
import { type WikiKind, TALK_KINDS } from "../../models/wiki/page";
import { WikiRecords } from "../../models/wiki/records";
import { DONE, listed, runWikiTool, type WikiToolContext } from "./tools";

// Writes the Wiki of a nui from what is new since the last time: an LLM reads the
// records some at a time, and changes the pages with tools. One such reading is a
// pass, whose changes are kept all at once when it is done. A pass that fails or
// does not come to an end keeps nothing, and its records are read again.

// A pass that takes more turns than this does not come to an end.
const MAX_TURNS = 40;
// The most characters of the pages that are tidied at once.
const TIDY_CHARS = 30_000;

export interface WikiDeps {
  db: D1Database;
  // The LLM with the tools for the talks, and without them for the notes.
  model(options: { talks: boolean }): WikiModel;
  now?: () => number;
  // Runs a pass under its name. The Workflow makes it a step, whose result is kept
  // and which runs again when it fails.
  step?: <T extends Serializable>(name: string, run: () => Promise<T>) => Promise<T>;
}

type Serializable = { [key: string]: number } | null;

export interface WikiResult {
  usd: number;
  // How many records the pages were written from.
  episodes: number;
  codingJobs: number;
  // Whether something is left, as the cost reached its limit.
  more: boolean;
}

const WRITE_TALKS = (days: string[]) =>
  [
    "下の会話を読んで、関係するページに書き足してください。関係するページがあれば、先に`read_pages`で読みます。なければ新しくつくります。",
    `「にっき」は、この日のものが要ります: ${days.join("、")}。もうあれば、書き足します。`,
  ].join("\n");

const TIDY = [
  "下のページは、いま書き足したところです。Wikiを読みやすく整理してください。整理することがなければ、そのまま`done`を呼びます。",
  "",
  "- 同じことを書いたページがあれば、内容を1つに移してから`merge_pages`でまとめます",
  "- 長くなりすぎたページや、2つのことが混ざったページは、分けます。人のページを分けるのは、3,000文字をこえたときだけです",
  "- 一覧のぜんぶを見て、置く場所の合わないページや、分け方の合わなくなったディレクトリがあれば、`move_page`と`move_directory`で直します。うまく分かれていれば、そのままにします",
  "- 「これまで」を古い順に並べ、同じことの行を1つにします",
  "- 食いちがうことがあれば、`find_talks`でもとの会話を確かめて直します。新しいほうの話を「いま」にします",
  "- もう終わったことを「これまで」へ移します",
  "- 関係するページへのリンクと、別の呼び名を足します。探すときに使いそうな広い言葉は、1行の説明に入れます",
].join("\n");

const WRITE_NOTES =
  "下は、わざをつくるときのメモです。調べてわかったことを「しらべたこと」のページにまとめてください。わざごとではなく、調べた内容ごとに1ページにし、「しらべたこと/天文」のような、分野のディレクトリに置きます。" +
  "同じことのページがあれば、そこへ書き足します。使ったわざの名前と、調べたページのURLを残します。頼んだ人のこと、そのわざだけの作業の記録、コードの細かい直しは書きません。書くことがなければ、そのまま`done`を呼びます。";

// Runs one pass until the LLM is done. Returns what it cost, and whether it came
// to an end.
async function run(model: WikiModel, text: string, context: WikiToolContext): Promise<{ usd: number; done: boolean }> {
  let usd = 0;
  let previous: string | null = null;
  let input: WikiInput = { text };
  for (let n = 1; n <= MAX_TURNS; n++) {
    const turn: { id: string; calls: WikiCall[]; usd: number } = await model.turn(previous, input);
    usd += turn.usd;
    previous = turn.id;
    const outputs: { id: string; output: string }[] = [];
    for (const { id, name, arguments: args } of turn.calls) {
      const output = await runWikiTool(name, args, context);
      if (output === DONE) return { usd, done: true };
      outputs.push({ id, output });
    }
    input = outputs.length > 0 ? { outputs } : { text: "ツールを使って続けてください。終わったら`done`を呼びます。" };
  }
  return { usd, done: false };
}

// The pages that wait to be tidied, as many as fit in a pass, at least one.
async function nextToTidy(wiki: NuiWiki): Promise<{ pages: { id: number; number: number }[]; text: string } | null> {
  const pages: { id: number; number: number }[] = [];
  const texts: string[] = [];
  let chars = 0;
  for (const { id, number, title, body } of await wiki.untidied()) {
    chars += body.length;
    if (pages.length > 0 && chars > TIDY_CHARS) break;
    pages.push({ id, number });
    // The LLM cannot count, and has to know which pages to split.
    texts.push(`## ${title}\n\n（本文は${body.length}文字）\n\n${body}`);
  }
  return pages.length > 0 ? { pages, text: texts.join("\n\n---\n\n") } : null;
}

export async function writeWiki(nuiId: string | null, maxUsd: number, deps: WikiDeps): Promise<WikiResult> {
  const now = deps.now ?? Date.now;
  const step: NonNullable<WikiDeps["step"]> = deps.step ?? ((_, run) => run());
  const wiki = new NuiWiki(deps.db, nuiId);
  const records = new WikiRecords(deps.db, nuiId);
  const result: WikiResult = { usd: 0, episodes: 0, codingJobs: 0, more: false };

  // The first text tells the work, the pages there are and the material. Returns what
  // it cost.
  const pass = async (kinds: readonly WikiKind[], work: string, material: string, days: string[], read: WikiRead): Promise<number> => {
    const talks = kinds !== RESEARCH;
    const draft = await WikiDraft.open(wiki, kinds);
    draft.show(material);
    const text = `${work}\n\n# いまあるページ\n\n${listed(draft.list())}\n\n# 資料\n\n${material}`;
    const { usd, done } = await run(deps.model({ talks }), text, { draft, records: talks ? records : null, days });
    if (!done) throw new Error(`the Wiki was not done after ${MAX_TURNS} turns`);
    await draft.save(read, now());
    return usd;
  };
  // Takes some at a time, until nothing is left or it cost too much. Returns how many
  // records it took.
  const each = async <T extends { numbers?: number[]; text: string }>(name: string, next: () => Promise<T | null>, write: (some: T) => Promise<number>): Promise<number> => {
    let count = 0;
    for (let n = 1; ; n++) {
      if (result.usd >= maxUsd) {
        result.more ||= (await next()) !== null;
        return count;
      }
      const done = await step(`${name}-${n}`, async () => {
        const some = await next();
        return some && { usd: await write(some), count: some.numbers?.length ?? 0 };
      });
      if (!done) return count;
      result.usd += done.usd;
      count += done.count;
    }
  };

  result.episodes = await each(
    "talks",
    () => records.nextEpisodes(),
    ({ numbers, days, text }) => pass(TALK_KINDS, WRITE_TALKS(days), text, days, { episodes: numbers }),
  );
  result.codingJobs = await each(
    "notes",
    () => records.nextCodingJobs(),
    ({ numbers, text }) => pass(RESEARCH, WRITE_NOTES, text, [], { codingJobs: numbers }),
  );
  // Last, so that a tidying that fails keeps nothing from being written. What is not
  // tidied now is the next time.
  await each(
    "tidy",
    () => nextToTidy(wiki),
    ({ pages, text }) => pass(TALK_KINDS, TIDY, text, [], { tidied: pages }),
  );
  return result;
}

const RESEARCH: readonly WikiKind[] = ["research"];
