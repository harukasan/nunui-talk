import type OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import deviceApi from "./prompts/device-api.md";
import persona from "./prompts/persona.md";
import { type FixRequest, NuiReply } from "./schema";

const INSTRUCTIONS = `${persona}\n\n${deviceApi}`;

export interface Generator {
  reply(transcript: string): Promise<NuiReply>;
  fix(req: FixRequest): Promise<NuiReply>;
}

export function openAIGenerator(client: OpenAI, model: string): Generator {
  const generate = async (input: string): Promise<NuiReply> => {
    const response = await client.responses.parse({
      model,
      instructions: INSTRUCTIONS,
      input,
      text: { format: zodTextFormat(NuiReply, "nui_reply") },
    });
    if (!response.output_parsed) {
      throw new Error("LLM returned no parsable output");
    }
    return response.output_parsed;
  };

  return {
    reply: (transcript) => generate(transcript),
    fix: ({ transcript, code, error }) =>
      generate(
        [
          "前回あなたが書いたコードがデバイスでエラーになりました。エラーを直したコードを返してください。",
          `ユーザーの発話: ${transcript}`,
          `コード:\n${code}`,
          `エラー:\n${error}`,
        ].join("\n\n"),
      ),
  };
}
