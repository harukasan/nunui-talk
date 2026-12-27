import type OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import nuiBody from "../prompts/body.md";
import deviceApi from "../prompts/device-api.md";
import persona from "../prompts/persona.md";
import { RECALL_MINUTES } from "../dashboard/recall";
import { type FixRequest, NuiReply } from "../schema";
import type { SkillSummary } from "../skills/store";
import type { Usage } from "../usage";

const INSTRUCTIONS = `${persona}\n\n${nuiBody}\n\n${deviceApi}`;

// Reads the conversation of the last minutes on this nui, for the LLM to look
// up when the speaker talks about it (さっきのしりとりのつづき).
export type Recall = () => Promise<string>;

export interface ReplyOptions {
  // Gets the speech as soon as the LLM has written it, so that the nui can
  // start speaking while the LLM still writes the code.
  onSpeech?: (speech: string) => void;
  // Lets the LLM read the recent conversation before it replies.
  recall?: Recall;
  // The last turns on this nui, for a question that goes on from them.
  context?: string | null;
  // Called when the LLM searched the web.
  onSearch?: () => void;
  // The skills of this nui that the reply may call by name.
  skills?: SkillSummary[];
}

export interface Generator {
  reply(transcript: string, options?: ReplyOptions): Promise<NuiReply>;
  // The code again, when it failed. skills are those the fixed code may run.
  fix(req: FixRequest, skills?: SkillSummary[]): Promise<NuiReply>;
  // The reply again, when its speech has characters the chip cannot read.
  fixSpeech(req: SpeechFixRequest): Promise<NuiReply>;
  // The reply again, when it called a skill that this nui does not have.
  fixSkill(req: SkillFixRequest, skills: SkillSummary[]): Promise<NuiReply>;
}

export interface SkillFixRequest {
  transcript: string;
  speech: string;
  skill: string;
}

// The skills that the LLM may call, after the instructions that do not change,
// so that those stay cached.
export function skillInstructions(skills: SkillSummary[] = []): string {
  if (skills.length === 0) return "";
  return [
    "",
    "",
    "## このぬいのわざ",
    "",
    "わざは、このぬいに名前をつけて保存してあるコードです。相手の頼みがわざの使いみちに合うときは、codeを書かずにskillにその名前をそのまま書きます（codeとsecondsはnull）。speechはいつもどおり書きます。下にない名前は書きません。",
    "",
    'codeの中から`Skill.run("名前")`でわざを動かすこともできます。わざが終わるまで待ってから次へ進みます。わざを2つ以上続けるときや、わざの前後にほかの動きをつけるときに使います。名前は下の一覧にあるものを、文字列でそのまま書きます。わざにかかる秒数はサーバーが足すので、secondsにはわざ以外の部分の秒数を書きます。次の例の名前は説明のためのものです。',
    "",
    "```ruby",
    'say("じゃんけんしよう。")',
    'Skill.run("じゃんけん")',
    'Skill.run("おどる")',
    "```",
    "",
    ...skills.map((s) => `- ${s.name}: ${s.summary}`),
  ].join("\n");
}

export interface SpeechFixRequest {
  transcript: string;
  speech: string;
  code: string | null;
  error: string;
}

// The speech in the JSON written so far, once its string is closed. Structured
// Outputs writes the properties in the order of the schema, and `speech` is first.
export function finishedSpeech(json: string): string | null {
  const match = /^\s*\{\s*"speech"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(json);
  return match ? JSON.parse(`"${match[1]}"`) : null;
}

export type ReasoningEffort = "low" | "medium" | "high";

const RECALL_TOOL = {
  type: "function" as const,
  name: "recent_conversation",
  description: `このぬいの、直近${RECALL_MINUTES}分の会話の記録を読みます。相手が「さっきの」「つづき」「まえの」など、前の会話のことを言ったときだけ呼びます。`,
  parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  strict: true,
};

// The web search, for questions that need what is new (天気, the latest
// version). The answers are for a child in Tokyo.
const WEB_SEARCH_TOOL = {
  type: "web_search" as const,
  user_location: { type: "approximate" as const, country: "JP", city: "Tokyo", timezone: "Asia/Tokyo" },
};

// The links and URLs that the web search puts into the text, which the chip
// cannot say: ([example.com](https://…)), [title](https://…) and bare URLs.
export function withoutLinks(speech: string): string {
  return speech
    .replace(/\s*\(?\[[^\]]*\]\([^)]*\)\)?/g, "")
    .replace(/\s*https?:\/\/\S+/g, "")
    .trim();
}

// effort is how much the model reasons before it writes, or its default.
// usage counts the tokens and the searches. With webSearch, the LLM may search
// the web once before it replies.
export function openAIGenerator(
  client: OpenAI,
  model: string,
  effort?: ReasoningEffort,
  usage?: Usage,
  webSearch = false,
): Generator {
  const generate = async (input: string, { onSpeech, recall, onSearch, skills }: ReplyOptions = {}): Promise<NuiReply> => {
    const tools = [...(recall ? [RECALL_TOOL] : []), ...(webSearch ? [WEB_SEARCH_TOOL] : [])];
    const base = {
      model,
      instructions: INSTRUCTIONS + skillInstructions(skills),
      ...(effort ? { reasoning: { effort } } : {}),
      text: { format: zodTextFormat(NuiReply, "nui_reply") },
      // One call at a time, as only one is answered, and one search at most,
      // as each takes seconds.
      ...(tools.length > 0 ? { tools, parallel_tool_calls: false } : {}),
      ...(webSearch ? { max_tool_calls: 1 } : {}),
    };
    // The speech goes out once, even if the first response has one and asks
    // for the recent conversation too.
    let told = false;
    const tell = onSpeech
      ? (speech: string) => {
          if (told) return;
          told = true;
          onSpeech(withoutLinks(speech));
        }
      : undefined;
    let response = await call({ ...base, input }, tell, onSearch);
    // The LLM may ask for the recent conversation once, and then replies.
    const asked = response.output.find((item) => item.type === "function_call");
    if (recall && asked?.type === "function_call") {
      const history = await recall();
      response = await call(
        {
          ...base,
          previous_response_id: response.id,
          input: [{ type: "function_call_output", call_id: asked.call_id, output: history }],
          tool_choice: "none",
        },
        tell,
        onSearch,
      );
    }
    if (!response.output_parsed) {
      throw new Error("LLM returned no parsable output");
    }
    return { ...response.output_parsed, speech: withoutLinks(response.output_parsed.speech) };
  };

  // One request to the LLM, streamed when the speech is wanted early.
  // The body is the same for both, but the SDK types them apart.
  const call = async (body: object, onSpeech?: (speech: string) => void, onSearch?: () => void) => {
    let response;
    if (onSpeech) {
      const stream = client.responses.stream(body as Parameters<typeof client.responses.stream>[0]);
      let text = "";
      let found = false;
      stream.on("response.output_text.delta", (event) => {
        if (found) return;
        text += event.delta;
        const speech = finishedSpeech(text);
        if (speech === null) return;
        found = true;
        onSpeech(speech);
      });
      response = await stream.finalResponse();
    } else {
      response = await client.responses.parse(body as Parameters<typeof client.responses.parse>[0]);
    }
    usage?.tokens(model, response.usage);
    const searches = response.output.filter((item) => item.type === "web_search_call").length;
    usage?.calls("web_search", searches);
    if (searches > 0) onSearch?.();
    return response as typeof response & { output_parsed: NuiReply | null };
  };

  return {
    reply: (transcript, options = {}) =>
      generate(options.context ? `${options.context}\n\n相手の発話: ${transcript}` : transcript, options),
    fix: ({ transcript, code, error }, skills) =>
      generate(
        [
          "前回あなたが書いたコードがデバイスでエラーになりました。エラーを直したコードを返してください。",
          `ユーザーの発話: ${transcript}`,
          `コード:\n${code}`,
          `エラー:\n${error}`,
        ].join("\n\n"),
        { skills },
      ),
    fixSkill: ({ transcript, speech, skill }, skills) =>
      generate(
        [
          `前回あなたはskillに「${skill}」と書きましたが、このぬいにそのわざはありません。skillには一覧にある名前だけを書くか、nullにしてcodeを書き、返事をもう一度返してください。`,
          `ユーザーの発話: ${transcript}`,
          `セリフ: ${speech}`,
        ].join("\n\n"),
        { skills },
      ),
    fixSpeech: ({ transcript, speech, code, error }) =>
      generate(
        [
          "前回あなたが書いたセリフ（speech）に、音声合成のチップが読めない文字がありました。セリフの書き方を守って書き直し、返事をもう一度返してください。",
          `ユーザーの発話: ${transcript}`,
          `セリフ: ${speech}`,
          `コード:\n${code ?? "（なし）"}`,
          `読めない文字:\n${error}`,
        ].join("\n\n"),
      ),
  };
}
