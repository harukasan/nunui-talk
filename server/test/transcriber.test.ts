import type OpenAI from "openai";
import { expect, it, vi } from "vitest";
import { openAITranscriber } from "../src/stt/transcriber";

it("sends the recording with the language and the keywords that OpenAI takes", async () => {
  const create = vi.fn(async (_body: Record<string, unknown>) => ({ text: "ペンライトつけて" }));
  const client = { audio: { transcriptions: { create } } } as unknown as OpenAI;
  const transcribe = openAITranscriber(client, "gpt-transcribe");
  expect(await transcribe(new ArrayBuffer(44), ["くま", "a<b"])).toBe("ペンライトつけて");
  expect(create).toHaveBeenCalledExactlyOnceWith({
    model: "gpt-transcribe",
    file: expect.any(File),
    languages: ["ja"],
    keywords: ["ぬい", "くま"],
  });
});
