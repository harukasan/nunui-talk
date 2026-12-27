import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, it } from "vitest";
import { CASES, REMEMBERED, STAGES } from "./cases";
import { ask, remember } from "./run";

// Not a test: a question that is answered wrong does not fail. reporter.ts
// counts the answers. Only a request that fails is a failure.

const { DB_MIGRATIONS, EVAL_RUNS, EVAL_MEMORY } = env as unknown as {
  DB_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
  EVAL_RUNS: string;
  EVAL_MEMORY: string;
};

beforeAll(async () => {
  await applyD1Migrations(env.DB, DB_MIGRATIONS);
  await remember(env);
});

const memories = EVAL_MEMORY === "both" ? [true, false] : [EVAL_MEMORY === "with"];

describe.concurrent("the nui", () => {
  for (const c of CASES) {
    // What was just said, and what needs no memory, is the same for both, so it
    // is asked once, of a nui of its own.
    for (const memory of REMEMBERED.includes(c.stage) ? memories : [false]) {
      for (let run = 1; run <= Number(EVAL_RUNS); run++) {
        it(`${STAGES[c.stage]}: ${c.ask} (${memory ? "記憶あり" : "記憶なし"} ${run})`, async ({ task }) => {
          (task.meta as { result?: unknown }).result = await ask(c, memory, env);
        });
      }
    }
  }
});
