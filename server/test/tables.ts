import { applyD1Migrations, env } from "cloudflare:test";
import type { Stores } from "../src/models/stores";

// Makes the tables in D1, for the tests that import this. Not a setup file of
// all tests: it loads the Worker before they can mock its modules. The migrations
// come from vitest.config.ts.
const { DB_MIGRATIONS } = env as unknown as { DB_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(env.DB, DB_MIGRATIONS);

// The stores of the models, whose jobs nothing runs.
export const storesOf = (stores: Partial<Stores> = {}): Stores => ({
  db: env.DB,
  now: Date.now,
  runner: { start: async () => {}, answered: async () => {} },
  ...stores,
});
