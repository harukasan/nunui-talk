import { applyD1Migrations, env } from "cloudflare:test";

// Makes the tables of the long-term memory, for the tests that import this. Not
// a setup file of all tests: it loads the Worker before they can mock its modules.
// The migrations come from vitest.config.ts.
const { MEMORY_MIGRATIONS } = env as unknown as { MEMORY_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(env.MEMORY, MEMORY_MIGRATIONS);
