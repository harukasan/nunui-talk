import type { Deps } from "./deps";

// Collects how long each step of a request takes.
// Workers only advance the clock on I/O, so CPU-only steps (the syntax check)
// may show 0ms when deployed.
export class Timings {
  private entries = new Map<string, { ms: number; count: number }>();

  record(name: string, ms: number) {
    const entry = this.entries.get(name) ?? { ms: 0, count: 0 };
    entry.ms += ms;
    entry.count += 1;
    this.entries.set(name, entry);
  }

  async measure<T>(name: string, promise: () => Promise<T>): Promise<T> {
    const start = Date.now();
    try {
      return await promise();
    } finally {
      this.record(name, Date.now() - start);
    }
  }

  // For the Server-Timing header, e.g. `stt;dur=812, llm;dur=2403;desc="2 calls"`.
  header(): string {
    return [...this.entries]
      .map(([name, { ms, count }]) => `${name};dur=${ms}${count > 1 ? `;desc="${count} calls"` : ""}`)
      .join(", ");
  }

  toJSON(): Record<string, number> {
    return Object.fromEntries([...this.entries].map(([name, { ms }]) => [name, ms]));
  }
}

export function timedDeps(deps: Deps, timings: Timings): Deps {
  return {
    transcribe: (...args) => timings.measure("stt", () => deps.transcribe(...args)),
    // Records "upload" and "stt" by itself, since they overlap.
    transcribeStream: deps.transcribeStream,
    generator: {
      reply: (transcript, onSpeech, recall) =>
        timings.measure("llm", () => deps.generator.reply(transcript, onSpeech, recall)),
      fix: (req) => timings.measure("llm", () => deps.generator.fix(req)),
      fixSpeech: (req) => timings.measure("llm", () => deps.generator.fixSpeech(req)),
    },
    choose: (transcript, choices) => timings.measure("choose", () => deps.choose(transcript, choices)),
    read: {
      number: (transcript) => timings.measure("read", () => deps.read.number(transcript)),
      word: (transcript, start) => timings.measure("read", () => deps.read.word(transcript, start)),
      answer: (question) => timings.measure("read", () => deps.read.answer(question)),
    },
    checkSyntax: (code) => timings.measure("syntax", () => deps.checkSyntax(code)),
    detectEnd: deps.detectEnd,
    record: deps.record,
    usage: deps.usage,
  };
}
