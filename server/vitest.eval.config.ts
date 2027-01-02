import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";
import { memorySetting } from "./evals/memory/setting";
import { speakerIdentificationStub } from "./test/speaker-identification-stub.ts";

// `pnpm run eval:memory` and `pnpm run eval:wiki`: ask the real models, which
// costs money, so they are not part of `pnpm test`.

const migrations = await readD1Migrations("./migrations");
const vars = existsSync(".dev.vars") ? parseEnv(readFileSync(".dev.vars", "utf8")) : {};
const key = process.env.OPENAI_API_KEY ?? vars.OPENAI_API_KEY;
if (!key) throw new Error("set OPENAI_API_KEY in .dev.vars or in the environment");

// The folder of evals/ to run.
const name = process.env.EVAL ?? "memory";

const runs = process.env.EVAL_RUNS ?? "3";
if (!/^[1-9]\d*$/.test(runs)) throw new Error("EVAL_RUNS is how many times to ask each question, such as 3");
const memory = memorySetting(process.env.EVAL_MEMORY);

// What to try in place of the setting in wrangler.jsonc, such as another model.
// SKILL_PROPOSALS=false asks without the instructions on making skills
// (src/prompts/skill-proposal.md).
const tried = Object.fromEntries(
  ["LLM_MODEL", "LLM_REASONING", "LLM_SERVICE_TIER", "SKILL_PROPOSALS", "WIKI_MODEL", "WIKI_REASONING"].flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  }),
);

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        workers: [speakerIdentificationStub],
        bindings: {
          OPENAI_API_KEY: key,
          REQUIRE_ACCESS: "false",
          DB_MIGRATIONS: migrations,
          EVAL_RUNS: runs,
          EVAL_MEMORY: memory,
          ...tried,
        },
      },
    }),
  ],
  test: {
    include: [`evals/${name}/*.eval.ts`],
    reporters: [[`./evals/${name}/reporter.ts`, tried]],
    maxConcurrency: 8,
    testTimeout: 120_000,
    // The Worker logs every reply.
    silent: true,
  },
});
