import type OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import { openAIFeelingsReader } from "../src/clients/openai/feelings";
import { FEELINGS, MOODS } from "../src/models/conversation/feelings";
import { Usage } from "../src/usage";

const choice = (name: string, chosen: string) => ({ type: "choice", name, choice: chosen });
const clientOf = (answers: object[]) => {
  const post = vi.fn(async (_path: string, _options: { body: { input: string; questions: { name: string; choices?: { value: string }[]; levels?: { label: string }[] }[] } }) => ({
    answers,
    usage: { input_tokens: 400, output_tokens: 9 },
  }));
  return { client: { post } as unknown as OpenAI, post };
};

describe("openAIFeelingsReader", () => {
  it("picks a feeling and a mood from what was said after the last turns", async () => {
    const { client, post } = clientOf([choice("feeling", "つかれた"), choice("mood", "しんぱい")]);
    const usage = new Usage();
    expect(await openAIFeelingsReader(client, usage)("つかれたなあ", "直前のやりとり")).toMatchObject({ feeling: "つかれた", mood: "しんぱい" });
    const [path, { body }] = post.mock.calls[0];
    expect(path).toBe("/decisions");
    expect(body.input).toBe("直前のやりとり\n\n相手の発話: つかれたなあ");
    expect(body.questions.map((q) => q.choices?.map((c) => c.value) ?? q.levels?.length)).toEqual([[...FEELINGS], [...MOODS], 5, 5]);
    // The output of the Decisions API is free.
    expect(usage.toJSON()).toEqual([expect.objectContaining({ model: "gpt-6-luna", input: 400, output: 0 })]);
  });

  it("gives the probabilities of all the choices, and the levels from 1 to 5", async () => {
    const { client } = clientOf([
      { ...choice("feeling", "うれしい"), probabilities: [{ value: "うれしい", probability: 0.61239 }, { value: "つかれた", probability: 0.3 }] },
      { ...choice("mood", "ごきげん"), probabilities: [{ value: "ごきげん", probability: 1 }, { value: "ねむい", probability: 0 }] },
      { type: "score", name: "brightness", score: 2.8126, probabilities: [{ value: 3, probability: 0.8 }] },
      { type: "score", name: "energy", score: 0 },
    ]);
    expect((await openAIFeelingsReader(client)("やったあ", null)).feelingsReading).toEqual({
      version: 2,
      feeling: { うれしい: 0.612, つかれた: 0.3 },
      mood: { ごきげん: 1 },
      brightness: 3.813,
      energy: 1,
    });
  });

  it("tells the feelings also when the levels are refused or missing", async () => {
    const { client } = clientOf([choice("feeling", "ふつう"), choice("mood", "のんびり"), { type: "refusal", name: "brightness" }]);
    expect(await openAIFeelingsReader(client)("やあ", null)).toEqual({
      feeling: "ふつう",
      mood: "のんびり",
      feelingsReading: { version: 2, feeling: {}, mood: {}, brightness: null, energy: null },
    });
  });

  it("fails when a question is refused or gets another answer", async () => {
    for (const mood of [{ type: "refusal", name: "mood" }, choice("mood", "ねむい")]) {
      const { client } = clientOf([choice("feeling", "ふつう"), mood]);
      await expect(openAIFeelingsReader(client)("やあ", null)).rejects.toThrow("no mood");
    }
  });
});
