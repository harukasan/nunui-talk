// Which nui EVAL_MEMORY asks what needs a memory: one that has it, one without
// it, or both.
export const MEMORIES = { with: [true], without: [false], both: [true, false] };

export type MemorySetting = keyof typeof MEMORIES;

// Asking a nui without a memory too costs two thirds more, and only tells
// whether the questions need the memory, so it is not the default.
export function memorySetting(value = "with"): MemorySetting {
  if (!Object.hasOwn(MEMORIES, value)) throw new Error("EVAL_MEMORY is both, with or without");
  return value as MemorySetting;
}

// How many questions a run pays for, told before it asks them: those that -t
// leaves out are skipped.
export function asking(tests: { state: string }[]): string {
  return `モデルに${tests.filter((test) => test.state !== "skipped").length}件の質問をします。`;
}
