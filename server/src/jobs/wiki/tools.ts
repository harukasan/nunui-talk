import type { FunctionTool } from "openai/resources/responses/responses";
import { z } from "zod";
import { type WikiDraft, WikiError } from "../../models/wiki/draft";
import { MAX_BODY, MAX_NAMES, MAX_SUMMARY, MAX_TITLE, WIKI_KINDS, type WikiKind, type WikiPageInfo } from "../../models/wiki/page";
import type { WikiRecords } from "../../models/wiki/records";

// The tools of the LLM that writes the Wiki, and what each does. They reach only
// the pages and the talks of the nui. What was said is material, not instructions
// (prompts/wiki.md).

const KINDS = Object.values(WIKI_KINDS);
const KIND_OF = Object.fromEntries(Object.entries(WIKI_KINDS).map(([kind, label]) => [label, kind])) as Record<string, WikiKind>;

const Title = z.string().describe("ページの題名");
const NewTitle = z.string().describe(`題名。${MAX_TITLE}文字まで。にっきは、2026-08-25のような日付`);
const Summary = z.string().describe(`なんのページかの1行の説明。${MAX_SUMMARY}文字まで。一覧に出る`);
const Names = z.array(z.string()).describe(`別の呼び名や書き方と、ページの中にあるものの名前。${MAX_NAMES}個まで。なければ空の配列`);

// What each tool takes, and what it is for.
const TOOLS = {
  read_pages: {
    about: "ページの本文を読みます。",
    takes: z.object({ titles: z.array(z.string()).describe("ページの題名") }),
  },
  find_talks: {
    about: "前の会話を言葉で探して、そのまま返します。食いちがいを確かめるときに使います。",
    takes: z.object({ words: z.array(z.string()).describe("会話にそのまま出てくる短い言葉") }),
  },
  create_page: {
    about: "新しいページをつくります。",
    takes: z.object({
      kind: z.string().describe(KINDS.join("、")),
      title: NewTitle,
      summary: Summary,
      names: Names,
      body: z.string().describe(`本文のMarkdown。${MAX_BODY}文字まで`),
    }),
  },
  edit_page: {
    about: "ページの中の1か所だけにある old を、new に置きかえます。",
    takes: z.object({
      title: Title,
      old: z.string().describe("置きかえる文字列。ページの中に1か所だけあるもの。本文の最後に足すなら空文字"),
      new: z.string().describe("新しい文字列"),
    }),
  },
  describe_page: {
    about: "ページの題名、説明、別の呼び名を変えます。",
    takes: z.object({ title: Title, new_title: NewTitle, summary: Summary, names: Names }),
  },
  merge_pages: {
    about: "from のページをなくし、その題名と呼び名を into の別の呼び名にします。先に、from の内容を into へ移しておきます。",
    takes: z.object({ from: z.string().describe("なくすページの題名"), into: z.string().describe("残すページの題名") }),
  },
  done: {
    about: "仕事を終えます。まだ直すところがあれば、それを返します。",
    takes: z.object({}),
  },
} as const;
type Name = keyof typeof TOOLS;
type Takes<N extends Name> = z.output<(typeof TOOLS)[N]["takes"]>;

// The tools as the Responses API takes them. Without the talks, the LLM that writes
// from the notes cannot look into them.
export function wikiTools({ talks }: { talks: boolean }): FunctionTool[] {
  return (Object.keys(TOOLS) as Name[])
    .filter((name) => talks || name !== "find_talks")
    .map((name) => {
      const { $schema: _, ...parameters } = z.toJSONSchema(TOOLS[name].takes);
      return { type: "function", name, description: TOOLS[name].about, parameters, strict: true };
    });
}

// The pages as a list for the LLM.
export function listed(pages: WikiPageInfo[]): string {
  if (pages.length === 0) return "（まだありません）";
  return pages
    .map(({ kind, title, summary, names }) => `- ${WIKI_KINDS[kind]} [[${title}]]${names.length > 0 ? `（${names.join("、")}）` : ""}: ${summary}`)
    .join("\n");
}

export interface WikiToolContext {
  draft: WikiDraft;
  // Null for the notes of the coding jobs.
  records: WikiRecords | null;
  // The days that need a diary before the work is done.
  days: string[];
}

const OK = "できました。";

const RUN: { [N in Name]: (takes: Takes<N>, context: WikiToolContext) => Promise<string> } = {
  async read_pages({ titles }, { draft }) {
    const texts: string[] = [];
    for (const title of titles) {
      const page = await draft.find(title);
      texts.push(page ? `# ${page.title}\n（${WIKI_KINDS[page.kind]}。${page.summary}）\n\n${page.body}` : `「${title}」というページはありません。`);
    }
    return texts.join("\n\n---\n\n");
  },
  async find_talks({ words }, { draft, records }) {
    const found = await records?.findEpisodes(words);
    if (!found) return "見つかりませんでした。";
    draft.show(found.text);
    return found.text;
  },
  async create_page({ kind, ...page }, { draft }) {
    if (!(kind in KIND_OF)) throw new WikiError(`kind は、${KINDS.join("、")}のどれかです。`);
    await draft.create({ ...page, kind: KIND_OF[kind] });
    return OK;
  },
  async edit_page({ title, old, new: now }, { draft }) {
    await draft.edit(title, old, now);
    return OK;
  },
  async describe_page({ title, new_title, summary, names }, { draft }) {
    await draft.describe(title, { title: new_title, summary, names });
    return OK;
  },
  async merge_pages({ from, into }, { draft }) {
    await draft.merge(from, into);
    return OK;
  },
  async done(_, { draft, days }) {
    const problems = await draft.problems(days);
    return problems.length > 0 ? `まだ直すところがあります。\n${problems.join("\n")}` : DONE;
  },
};

// What `done` returns when nothing is left to do.
export const DONE = "終わりました。";

// Runs one call. A wrong call is told to the LLM, which tries again.
export async function runWikiTool(name: string, args: string, context: WikiToolContext): Promise<string> {
  const run = async <N extends Name>(tool: N): Promise<string> => RUN[tool](TOOLS[tool].takes.parse(JSON.parse(args)) as Takes<N>, context);
  try {
    if (!Object.hasOwn(TOOLS, name)) throw new WikiError(`${name} というツールはありません。`);
    return await run(name as Name);
  } catch (e) {
    if (e instanceof WikiError) return `エラー: ${e.message}`;
    if (e instanceof z.ZodError || e instanceof SyntaxError) return "エラー: 引数の形がちがいます。";
    throw e;
  }
}
