import type OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import deviceApi from "../prompts/device-api.md";
import persona from "../prompts/persona.md";
import { type FixRequest, NuiReply } from "../schema";
import type { Usage } from "../usage";

const INSTRUCTIONS = `${persona}\n\n${deviceApi}`;

export interface Generator {
  // With onSpeech, the speech is passed on as soon as the LLM has written it,
  // so that the nui can start speaking while the LLM still writes the code.
  reply(transcript: string, onSpeech?: (speech: string) => void): Promise<NuiReply>;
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

// effort is how much the model reasons before it writes, or its default.
// usage counts the tokens.
export function openAIGenerator(client: OpenAI, model: string, effort?: ReasoningEffort, usage?: Usage): Generator {
  const generate = async (input: string, onSpeech?: (speech: string) => void): Promise<NuiReply> => {
    const body = {
      model,
      instructions: INSTRUCTIONS,
      input,
      ...(effort ? { reasoning: { effort } } : {}),
      text: { format: zodTextFormat(NuiReply, "nui_reply") },
    };
    let response;
    if (onSpeech) {
      const stream = client.responses.stream(body);
      let text = "";
      let told = false;
      stream.on("response.output_text.delta", (event) => {
        if (told) return;
        text += event.delta;
        const speech = finishedSpeech(text);
        if (speech === null) return;
        told = true;
        onSpeech(speech);
      });
      response = await stream.finalResponse();
    } else {
      response = await client.responses.parse(body);
    }
    usage?.tokens(model, response.usage);
    if (!response.output_parsed) {
      throw new Error("LLM returned no parsable output");
    }
    return response.output_parsed;
  };

  return {
    reply: (transcript, onSpeech) => generate(transcript, onSpeech),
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
