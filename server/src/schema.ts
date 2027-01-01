import { z } from "zod";
import type { GoneSkill, SkillRef } from "./models/skills/calls";
import { SkillProposalInput } from "./models/skills/proposal";

// What the LLM returns. `code` is null when the nui only talks. With `skill`,
// the server puts the code of that skill into `code` and `seconds`.
export const NuiReply = z.object({
  speech: z
    .string()
    .describe("ぬいがしゃべるセリフ。音声合成のチップがそのまま読むので、発音どおりのひらがなで書く（漢字なし、助詞の「は」は「わ」）"),
  skill: z
    .string()
    .nullable()
    .describe("保存してあるわざを動かすときの、その名前。そのときcodeとsecondsはnull。わざを使わないならnull"),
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

// What the LLM writes: the reply, and a skill that it offers to make in place
// of a code. The offer stays on the server (see models/skills/proposal-store.ts).
export const LlmReply = NuiReply.extend({
  proposal: SkillProposalInput.nullable().describe(
    "新しいわざをつくると提案するときだけ書く。そのときcode、skill、secondsはnull。ほかのときはnull",
  ),
});
export type LlmReply = z.infer<typeof LlmReply>;
// The skill that the speaker asked to delete, which the server asks about
// (see views/confirm.ts): a field of the reply for a nui that can delete one.
export const DeleteSkill = z
  .string()
  .nullable()
  .describe("わざを消すよう頼まれたときだけ、そのわざの名前。そのときcode、skill、secondsはnull。ほかのときはnull");
// What the reply passes to the skill of `skill`: a field of the reply for a nui
// that passes arguments (see models/skills/args.ts). The values are text, which the
// server reads as the type of each argument.
export const SkillArgsGiven = z
  .array(z.object({ name: z.string().describe("引数の名前"), value: z.string().describe("値。整数なら算用数字") }))
  .nullable()
  .describe("skillのわざに渡す引数。わざの一覧のargsにあり、相手が言ったものだけ。なければnull");
// The offer, the skill to delete and the arguments are left out where a reply
// has none, such as in tests.
export type GeneratedReply = NuiReply & {
  proposal?: SkillProposalInput | null;
  delete_skill?: string | null;
  skill_args?: z.infer<typeof SkillArgsGiven>;
};

// What the server returns to the device. skills are the skills that the code
// runs with Skill.run, on a nui that keeps them (docs/rpc.md).
export type TalkResponse = NuiReply & { transcript: string; skills?: (SkillRef | GoneSkill)[] };

// What the code said with say, in order: up to 100 lines of the chip's length.
export const Said = z.array(z.string().max(1023)).max(100);

// What the device sends when a code ended, with what it said since its last
// request.
export const SaidRequest = z.object({ said: Said.min(1) });

// The params of the "code.get" call of ぬいRPC: the id of a compiled code of
// one of the nui's skills (16 hex digits).
export const CodeParams = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/, "id must be the id of a code") });

// The params of the "skill.started" notification: the skill's name too, since
// two skills with the same code have the same id.
export const SkillStartedParams = CodeParams.extend({ name: z.string().min(1).max(100) });

// How a skill went on the nui: it ended by itself, had an exception, ran too
// long, or was stopped (skill_runs in docs/database.md).
export const SkillRunResult = z.enum(["done", "error", "timeout", "stopped"]);
export type SkillRunResult = z.infer<typeof SkillRunResult>;

// The params of the "skill.ended" notification: the skill as in
// "skill.started", and how it went. ms is how long it took.
export const SkillEndedParams = SkillStartedParams.extend({
  result: SkillRunResult,
  error: z.string().max(2000).optional(),
  ms: z.number().int().min(0),
});

// What listen in the code on the device asks to hear. With choices, one of
// them comes back; with mode "number" the number that was said, and with "word"
// the word that was answered in hiragana. Without either, only the transcript
// comes back.
const HearRequest = z
  .object({
    choices: z
      .array(z.string().min(1))
      .min(1)
      .max(10)
      .transform((choices) => [...new Set(choices)])
      .optional(),
    mode: z.enum(["number", "word"]).optional(),
    // With mode "word": the kana the word should start with (しりとり), so that
    // a word misheard at its start (いんご) is read as the near one (りんご).
    start: z.string().length(1).optional(),
    // What the code said with say since the last request, for the dashboard.
    said: Said.optional(),
  })
  .refine((request) => !(request.choices && request.mode), "choices and mode cannot go together");
export type HearRequest = z.infer<typeof HearRequest>;

// What the "hear" call returns: `choice` is one of the choices, `number` and
// `word` what the mode asked for, each null if it was not heard.
export type HearResponse = { transcript: string; choice?: string | null; number?: number | null; word?: string | null };

// The params of the "talk", "think" and "hear" calls of ぬいRPC (docs/rpc.md).
// rate is of the PCM that the call streams, and stopped is the turn that a tap
// cut off. The end detector resamples the PCM to 24kHz, so a very low rate
// would make it far larger.
const Rate = z.number().int().min(8000).max(48000).default(16000);
const Stopped = z.string().max(64).optional();
// pr is the revision of the nui's PicoRuby, which the mrb of a skill must be
// compiled by.
const Nui = { pr: z.string().max(64).optional() };
// started_by is what started the talk on the nui, to tell how often it starts
// to listen when nobody called it.
const StartedBy = z.enum(["tap", "wake_word"]);
export type StartedBy = z.infer<typeof StartedBy>;
// wake_word_bytes is how much of the PCM, at its start, is the wake word that
// started the talk, for telling whose voice it is: 3 s at 16kHz at most.
const WakeWordBytes = z.number().int().min(0).max(96000).multipleOf(2).optional();
export const TalkParams = z.object({
  rate: Rate,
  stopped: Stopped,
  started_by: StartedBy.optional(),
  wake_word_bytes: WakeWordBytes,
  ...Nui,
});
// text is what the code heard and passed on with think, for the nui to reply to.
export const ThinkParams = z.object({ text: z.string().min(1).max(2000), stopped: Stopped, ...Nui });
export const HearParams = z.object({ rate: Rate }).and(HearRequest);
// The proposal to make a skill that the code of the server accepts.
export const AcceptProposalParams = z.object({ id: z.string().min(1).max(64) });
// The answer to a question about the skill that is being made, null when nobody
// answered.
export const AnswerQuestionParams = z.object({ id: z.string().min(1).max(64), answer: z.string().max(500).nullable() });

// The skill to delete, by its name, which the code of the server gives.
export const DeleteSkillParams = z.object({ name: z.string().min(1).max(100) });
export const NoParams = z.object({});

// What the code asks the LLM with ask.
export const AskRequest = z.object({ question: z.string().min(1).max(2000) });
export type AskRequest = z.infer<typeof AskRequest>;
export type AskResponse = { answer: string | null };

// What the code looks up on the web with web_search: the question, the fields
// of each thing found, by name with what goes in each (without them, one
// answer), how many things, and whether those that the same question found
// before on this nui are left out.
export const WebSearchRequest = z.object({
  question: z.string().min(1).max(2000),
  fields: z
    .record(z.string().min(1).max(32), z.string().min(1).max(200))
    .refine((fields) => Object.keys(fields).length >= 1 && Object.keys(fields).length <= 8, "fields takes 1 to 8 names")
    .optional(),
  count: z.number().int().min(1).max(5).default(1),
  no_repeat: z.boolean().default(false),
});
export type WebSearchRequest = z.infer<typeof WebSearchRequest>;
// The things found, each with the text of every field, or null.
export type WebSearchResponse = { items: Record<string, string>[] | null };

export const TextRequest = z.object({ text: z.string().min(1) });

export const FixRequest = z.object({
  transcript: z.string(),
  code: z.string(),
  error: z.string(),
});
export type FixRequest = z.infer<typeof FixRequest>;
