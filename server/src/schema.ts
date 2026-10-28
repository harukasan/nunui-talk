import { z } from "zod";

// What the LLM returns. `code` is null when the nui only talks.
export const NuiReply = z.object({
  speech: z
    .string()
    .describe("ぬいがしゃべるセリフ。音声合成のチップがそのまま読むので、発音どおりのひらがなで書く（漢字なし、助詞の「は」は「わ」）"),
  code: z
    .string()
    .nullable()
    .describe("デバイスで実行するPicoRubyのコード。動きが不要ならnull"),
  seconds: z
    .number()
    .int()
    .nullable()
    .describe("codeが終わるまでにかかる秒数の見積もり。codeがnullならnull"),
  stop: z
    .boolean()
    .describe("いま動いているコードを止めるならtrue。codeを返すときは、前のコードはいつも止まる"),
});
export type NuiReply = z.infer<typeof NuiReply>;

// What the server returns to the device.
export type TalkResponse = NuiReply & { transcript: string };

// The first text message on /v1/hear. Without choices, only the transcript comes back.
export const HearRequest = z.object({
  choices: z
    .array(z.string().min(1))
    .min(1)
    .max(10)
    .transform((choices) => [...new Set(choices)])
    .optional(),
});
export type HearRequest = z.infer<typeof HearRequest>;

// What /v1/hear returns: `choice` is one of the choices, or null if none was
// heard. Without choices, there is no `choice`.
export type HearResponse = { transcript: string; choice?: string | null };

export const TextRequest = z.object({ text: z.string().min(1) });

export const FixRequest = z.object({
  transcript: z.string(),
  code: z.string(),
  error: z.string(),
});
export type FixRequest = z.infer<typeof FixRequest>;
