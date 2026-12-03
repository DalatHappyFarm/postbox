import { defineConfig } from "vitest/config";

// The same suite runs on both databases: Postgres (PGlite) and Cloudflare D1 (node:sqlite); test/helpers.ts reads POSTBOX_DB.
export default defineConfig({
  test: {
    execArgv: ["--disable-warning=ExperimentalWarning"], // node:sqlite still warns on every import
    testTimeout: 30_000, // starting PGlite takes longer than the 5 s default on a busy machine
    hookTimeout: 30_000,
    projects: [
      { extends: true, test: { name: "pg", env: { POSTBOX_DB: "pg" } } },
      { extends: true, test: { name: "d1", env: { POSTBOX_DB: "d1" } } },
    ],
  },
});
