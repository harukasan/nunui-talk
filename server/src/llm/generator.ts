import type OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import deviceApi from "../prompts/device-api.md";
import persona from "../prompts/persona.md";
import { type FixRequest, NuiReply } from "../schema";

const INSTRUCTIONS = `${persona}\n\n${deviceApi}`;

export interface Generator {
  // With onSpeech, the speech is passed on as soon as the LLM has written it,
  // so that the nui can start speaking while the LLM still writes the code.
  reply(transcript: string, onSpeech?: (speech: string) => void): Promise<NuiReply>;
  fix(req: FixRequest): Promise<NuiReply>;
  // Which of the choices the speaker meant, or null for none of them.
  choose(transcript: string, choices: string[]): Promise<string | null>;
}

const CHOOSE_INSTRUCTIONS =
  "ぬいぐるみが相手に質問をして、選択肢から答えてもらいました。音声認識した相手の発話が、どの選択肢を選んだかを答えてください。" +
  "言い換え（「いし」なら「ぐー」）や聞き間違いも考えます。どれも選んでいなければnullにします。";

// The speech in the JSON written so far, once its string is closed. Structured
// Outputs writes the properties in the order of the schema, and `speech` is first.
export function finishedSpeech(json: string): string | null {
  const match = /^\s*\{\s*"speech"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(json);
  return match ? JSON.parse(`"${match[1]}"`) : null;
}

export function openAIGenerator(client: OpenAI, model: string): Generator {
  const generate = async (input: string, onSpeech?: (speech: string) => void): Promise<NuiReply> => {
    const body = {
      model,
      instructions: INSTRUCTIONS,
      input,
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
    if (!response.output_parsed) {
      throw new Error("LLM returned no parsable output");
    }
    return response.output_parsed;
  };

  const choose = async (transcript: string, choices: string[]): Promise<string | null> => {
    const Choice = z.object({ choice: z.enum(choices as [string, ...string[]]).nullable() });
    const response = await client.responses.parse({
      model,
      instructions: CHOOSE_INSTRUCTIONS,
      input: `選択肢: ${JSON.stringify(choices)}\n相手の発話: ${transcript}`,
      text: { format: zodTextFormat(Choice, "choice") },
    });
    return response.output_parsed?.choice ?? null;
  };

  return {
    reply: (transcript, onSpeech) => generate(transcript, onSpeech),
    choose,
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
