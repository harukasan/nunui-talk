import type OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import deviceApi from "../prompts/device-api.md";
import persona from "../prompts/persona.md";
import { RECALL_MINUTES } from "../dashboard/recall";
import { type FixRequest, NuiReply } from "../schema";
import type { Usage } from "../usage";

const INSTRUCTIONS = `${persona}\n\n${deviceApi}`;

// Reads the conversation of the last minutes on this nui, for the LLM to look
// up when the speaker talks about it (さっきのしりとりのつづき).
export type Recall = () => Promise<string>;

export interface Generator {
  // With onSpeech, the speech is passed on as soon as the LLM has written it,
  // so that the nui can start speaking while the LLM still writes the code.
  // With recall, the LLM may read the recent conversation before it replies.
  reply(transcript: string, onSpeech?: (speech: string) => void, recall?: Recall): Promise<NuiReply>;
  fix(req: FixRequest): Promise<NuiReply>;
  // The reply again, when its speech has characters the chip cannot read.
  fixSpeech(req: SpeechFixRequest): Promise<NuiReply>;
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

// effort is how much the model reasons before it writes, or its default.
// usage counts the tokens.
export function openAIGenerator(client: OpenAI, model: string, effort?: ReasoningEffort, usage?: Usage): Generator {
  const generate = async (input: string, onSpeech?: (speech: string) => void, recall?: Recall): Promise<NuiReply> => {
    const base = {
      model,
      instructions: INSTRUCTIONS,
      ...(effort ? { reasoning: { effort } } : {}),
      text: { format: zodTextFormat(NuiReply, "nui_reply") },
      // One call at a time, as only one is answered.
      ...(recall ? { tools: [RECALL_TOOL], parallel_tool_calls: false } : {}),
    };
    // The speech goes out once, even if the first response has one and asks
    // for the recent conversation too.
    let told = false;
    const tell = onSpeech
      ? (speech: string) => {
          if (told) return;
          told = true;
          onSpeech(speech);
        }
      : undefined;
    let response = await call({ ...base, input }, tell);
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
      );
    }
    if (!response.output_parsed) {
      throw new Error("LLM returned no parsable output");
    }
    return response.output_parsed;
  };

  // One request to the LLM, streamed when the speech is wanted early.
  // The body is the same for both, but the SDK types them apart.
  const call = async (body: object, onSpeech?: (speech: string) => void) => {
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
    return response as typeof response & { output_parsed: NuiReply | null };
  };

  return {
    reply: (transcript, onSpeech, recall) => generate(transcript, onSpeech, recall),
    fix: ({ transcript, code, error }) =>
      generate(
        [
          "前回あなたが書いたコードがデバイスでエラーになりました。エラーを直したコードを返してください。",
          `ユーザーの発話: ${transcript}`,
          `コード:\n${code}`,
          `エラー:\n${error}`,
        ].join("\n\n"),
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
