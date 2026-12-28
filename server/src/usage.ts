// What one request used of each model: tokens for the LLMs, and seconds of
// audio for the speech recognition, which is priced by the minute.
export type ModelUsage = {
  model: string;
  input: number;
  // Of the input, what the prompt cache served, which costs less.
  cachedInput: number;
  output: number;
  audioSeconds: number;
  // Calls of a tool priced by the call, such as web_search.
  calls: number;
};

// The usage that the Responses API returns.
export interface ResponseUsage {
  input_tokens: number;
  output_tokens: number;
  input_tokens_details?: { cached_tokens?: number } | null;
}

// Collects the usage of one request, model by model.
export class Usage {
  private models = new Map<string, ModelUsage>();

  // tier is the service tier that the response says it was served with. Fast
  // mode costs more, so it is counted apart from the same model in Standard.
  tokens(model: string, usage: ResponseUsage | null | undefined, tier?: string | null) {
    if (!usage) return;
    // The older models answer "priority", the former name of Fast mode.
    const entry = this.entry(tier === "fast" || tier === "priority" ? `${model} (fast)` : model);
    entry.input += usage.input_tokens;
    entry.cachedInput += usage.input_tokens_details?.cached_tokens ?? 0;
    entry.output += usage.output_tokens;
  }

  audio(model: string, seconds: number) {
    this.entry(model).audioSeconds += seconds;
  }

  calls(tool: string, count: number) {
    if (count > 0) this.entry(tool).calls += count;
  }

  toJSON(): ModelUsage[] {
    return [...this.models.values()];
  }

  private entry(model: string): ModelUsage {
    let entry = this.models.get(model);
    if (!entry) {
      entry = { model, input: 0, cachedInput: 0, output: 0, audioSeconds: 0, calls: 0 };
      this.models.set(model, entry);
    }
    return entry;
  }
}

// OpenAI's prices in USD, Standard and, with "(fast)", Fast mode, from https://developers.openai.com/api/docs/pricing
// as of 2026-12-28: per 1M tokens for the LLMs (prompts up to 272K tokens),
// per minute of audio for the speech recognition, and per call for the web
// search, whose results are billed as the model's input tokens.
export const PRICES: Record<
  string,
  { input?: number; cachedInput?: number; output?: number; perMinute?: number; perCall?: number }
> = {
  "gpt-6.2-sol": { input: 2.0, cachedInput: 0.1, output: 10.0 },
  "gpt-6.2-sol (fast)": { input: 4.0, cachedInput: 0.2, output: 20.0 },
  "gpt-6.1-sol (fast)": { input: 4.0, cachedInput: 0.2, output: 20.0 },
  "gpt-6.1-sol": { input: 2.0, cachedInput: 0.1, output: 10.0 },
  "gpt-6-sol": { input: 2.0, cachedInput: 0.2, output: 10.0 },
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, output: 0.5 },
  "gpt-transcribe": { perMinute: 0.0045 },
  "gpt-live-transcribe": { perMinute: 0.017 },
  web_search: { perCall: 0.01 },
};

// What the usage costs in USD, or null for a model without a price.
export function costOf(usage: ModelUsage): number | null {
  const price = PRICES[usage.model];
  if (!price) return null;
  const uncached = usage.input - usage.cachedInput;
  return (
    (uncached * (price.input ?? 0) + usage.cachedInput * (price.cachedInput ?? 0) + usage.output * (price.output ?? 0)) /
      1_000_000 +
    (usage.audioSeconds / 60) * (price.perMinute ?? 0) +
    usage.calls * (price.perCall ?? 0)
  );
}
