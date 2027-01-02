import type OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import type { Said } from "../../models/memory/recent-talks";
import { dateOf } from "../../models/memory/search";
import type { Post, Thread } from "../../models/verse/board";
import { MEMBERS } from "../../models/verse/members";
import nuiBody from "../../prompts/body.md";
import persona from "../../prompts/persona.md";
import versePrompt from "../../prompts/verse.md";
import type { Usage } from "../../usage";
import type { ReasoningEffort } from "./generator";

// What the nui reads before it writes on nunui-verse.
export interface VerseReading {
  now: number;
  // The threads with new posts, and which posts are new, and which call the nui.
  threads: Thread[];
  fresh: Set<number>;
  calling: Set<number>;
  // Its own latest posts, newest first.
  mine: Post[];
  // What people and the nuis talked about lately.
  talks: Said[];
  // How many replies it may write, other than to the owner's calls.
  replies: number;
  // Whether it may write a post that replies to none.
  speaksUp: boolean;
}

export interface Draft {
  replyTo: number | null;
  body: string;
}

// Thinks of what the nui writes, which may be nothing.
export type VerseWriter = (reading: VerseReading) => Promise<Draft[]>;

const Drafts = z.object({ posts: z.array(z.object({ reply_to: z.number().int().nullable(), body: z.string() })) });

const INSTRUCTIONS = `${persona}\n\n${nuiBody}\n\n${versePrompt}`;

export function openAIVerseWriter(client: OpenAI, model: string, effort?: ReasoningEffort, usage?: Usage): VerseWriter {
  return async (reading) => {
    const response = await client.responses.parse({
      model,
      input: [
        { role: "developer", content: INSTRUCTIONS },
        { role: "developer", content: nowText(reading) },
        { role: "user", content: readingText(reading) },
      ],
      text: { format: zodTextFormat(Drafts, "verse_posts") },
      ...(effort ? { reasoning: { effort } } : {}),
    });
    usage?.tokens(model, response.usage, response.service_tier);
    if (!response.output_parsed) throw new Error("LLM returned no parsable output");
    return response.output_parsed.posts.map(({ reply_to, body }) => ({ replyTo: reply_to, body: body.trim() }));
  };
}

function nowText({ now, replies, speaksUp }: VerseReading): string {
  return [
    `いまは${dateOf(now)}（日本時間）です。`,
    `はるかさんからの呼びかけのほかに、返信できるのは${replies}件までです。`,
    speaksUp ? "自分からの投稿を、1件だけ書いてもかまいません。" : "いまは、自分からの投稿は書けません。返信だけを書けます。",
  ].join("\n");
}

// All of it is JSON, as data apart from the instructions.
function readingText({ threads, fresh, calling, mine, talks }: VerseReading): string {
  const postJson = ({ id, author, body, replyTo, createdAt, deleted }: Post) => ({
    id,
    author: MEMBERS[author].name,
    at: dateOf(createdAt),
    ...(replyTo === null ? {} : { reply_to: replyTo }),
    ...(fresh.has(id) ? { new: true } : {}),
    ...(calling.has(id) ? { calls_you: true } : {}),
    body: deleted ? "（消された投稿）" : body,
  });
  const part = (title: string, items: unknown[]) => `${title}:\n${items.length > 0 ? items.map((item) => JSON.stringify(item)).join("\n") : "（なし）"}`;
  return [
    part("新しい投稿のあるスレッド（1行に1つ、投稿は古い順）", threads.map((thread) => thread.map(postJson))),
    part("あなたの最近の投稿", mine.map(postJson)),
    part("最近の、ぬいと人との会話", talks.map(({ at, speaker, text }) => ({ at: dateOf(at), speaker: speaker === "nui" ? "ぬい" : "人", text }))),
  ].join("\n\n");
}
