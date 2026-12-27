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

for (const memory of [true, false]) {
  if (EVAL_MEMORY !== "both" && EVAL_MEMORY !== (memory ? "with" : "without")) continue;
  describe.concurrent(memory ? "with the memory" : "without the memory", () => {
    for (const c of CASES) {
      // What was just said, and what needs no memory, is the same for both.
      const remembered = REMEMBERED.includes(c.stage);
      if (!memory && !remembered) continue;
      for (let run = 1; run <= Number(EVAL_RUNS); run++) {
        it(`${STAGES[c.stage]}: ${c.ask} (${run})`, async ({ task }) => {
          // A question with something said before it has a nui of its own.
          (task.meta as { result?: unknown }).result = await ask(c, memory && remembered, env);
        });
      }
    }
  });
}
