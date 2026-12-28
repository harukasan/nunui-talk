import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

// `pnpm run eval:memory`: asks the real models, which costs money, so it is not
// part of `pnpm test`.

const migrations = await readD1Migrations("./migrations");
const vars = existsSync(".dev.vars") ? parseEnv(readFileSync(".dev.vars", "utf8")) : {};
const key = process.env.OPENAI_API_KEY ?? vars.OPENAI_API_KEY;
if (!key) throw new Error("set OPENAI_API_KEY in .dev.vars or in the environment");

const runs = process.env.EVAL_RUNS ?? "3";
if (!/^[1-9]\d*$/.test(runs)) throw new Error("EVAL_RUNS is how many times to ask each question, such as 3");
// Asking a nui without a memory too costs two thirds more, and only tells
// whether the questions need the memory, so it is not the default.
const memory = process.env.EVAL_MEMORY ?? "with";
if (!["both", "with", "without"].includes(memory)) throw new Error("EVAL_MEMORY is both, with or without");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          OPENAI_API_KEY: key,
          REQUIRE_ACCESS: "false",
          DB_MIGRATIONS: migrations,
          EVAL_RUNS: runs,
          EVAL_MEMORY: memory,
          // SKILL_PROPOSALS=true asks with the instructions on making skills
          // (src/prompts/skill-proposal.md), as wrangler.jsonc's var will.
          ...(process.env.SKILL_PROPOSALS ? { SKILL_PROPOSALS: process.env.SKILL_PROPOSALS } : {}),
        },
      },
    }),
  ],
  test: {
    include: ["evals/**/*.eval.ts"],
    reporters: ["./evals/memory/reporter.ts"],
    maxConcurrency: 8,
    testTimeout: 120_000,
    // The Worker logs every reply.
    silent: true,
  },
});
