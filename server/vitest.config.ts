import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: { OPENAI_API_KEY: "test-key", REQUIRE_MTLS: "false", REQUIRE_ACCESS: "false", DB_MIGRATIONS: migrations },
      },
    }),
  ],
});
