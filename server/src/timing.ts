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
    generator: {
      reply: (transcript, options) => timings.measure("llm", () => deps.generator.reply(transcript, options)),
      fix: (req) => timings.measure("llm", () => deps.generator.fix(req)),
      fixSpeech: (req) => timings.measure("llm", () => deps.generator.fixSpeech(req)),
      fixSkill: (req, skills, skillArgs) => timings.measure("llm", () => deps.generator.fixSkill(req, skills, skillArgs)),
      fixProposal: (req) => timings.measure("llm", () => deps.generator.fixProposal(req)),
    },
    llmSocket: deps.llmSocket,
    readFeelings: (transcript, context) => timings.measure("feel", () => deps.readFeelings(transcript, context)),
    choose: (transcript, choices) => timings.measure("choose", () => deps.choose(transcript, choices)),
    read: {
      number: (transcript) => timings.measure("read", () => deps.read.number(transcript)),
      word: (transcript, start) => timings.measure("read", () => deps.read.word(transcript, start)),
      answer: (question) => timings.measure("read", () => deps.read.answer(question)),
    },
    webSearch: (request, seen) => timings.measure("webSearch", () => deps.webSearch(request, seen)),
    checkSyntax: (code) => timings.measure("syntax", () => deps.checkSyntax(code)),
    detectEnd: deps.detectEnd,
    readVoice: (pcm) => timings.measure("voice", () => deps.readVoice(pcm)),
    warmVoice: deps.warmVoice,
    skills: {
      usable: (deviceId) => timings.measure("skills", () => deps.skills.usable(deviceId)),
      get: (deviceId, name) => timings.measure("skills", () => deps.skills.get(deviceId, name)),
      remove: (deviceId, name) => timings.measure("skills", () => deps.skills.remove(deviceId, name)),
      code: (deviceId, id) => timings.measure("skills", () => deps.skills.code(deviceId, id)),
      compiled: (skill, source) => timings.measure("skills", () => deps.skills.compiled(skill, source)),
      ran: (deviceId, run) => timings.measure("skills", () => deps.skills.ran(deviceId, run)),
    },
    skillProposals: {
      propose: (nuiId, proposal) => timings.measure("skillProposals", () => deps.skillProposals.propose(nuiId, proposal)),
      accept: (nuiId, proposalId) => timings.measure("skillProposals", () => deps.skillProposals.accept(nuiId, proposalId)),
      check: (nuiId, proposalId) => timings.measure("skillProposals", () => deps.skillProposals.check(nuiId, proposalId)),
    },
    skillCodingJobNotices: {
      unread: (nuiId) => timings.measure("skillCodingJobNotices", () => deps.skillCodingJobNotices.unread(nuiId)),
      sent: (ids) => timings.measure("skillCodingJobNotices", () => deps.skillCodingJobNotices.sent(ids)),
      open: (nuiId) => timings.measure("skillCodingJobNotices", () => deps.skillCodingJobNotices.open(nuiId)),
    },
    skillCodingJobQuestions: {
      next: (nuiId) => timings.measure("skillCodingJobQuestions", () => deps.skillCodingJobQuestions.next(nuiId)),
      asked: (id) => timings.measure("skillCodingJobQuestions", () => deps.skillCodingJobQuestions.asked(id)),
      answer: (nuiId, id, answer) => timings.measure("skillCodingJobQuestions", () => deps.skillCodingJobQuestions.answer(nuiId, id, answer)),
    },
    record: deps.record,
    listening: deps.listening,
    usage: deps.usage,
  };
}
