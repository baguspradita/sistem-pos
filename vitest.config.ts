import fs from "node:fs";
import path from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const envFilePath = path.join(rootDir, ".env");

if (fs.existsSync(envFilePath)) {
  loadEnvFile(envFilePath);
}

// Keep test suites deterministic even when local .env runs in SINGLE_TENANT_MODE=true.
process.env.SINGLE_TENANT_MODE = "false";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.join(rootDir, "src"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 15000,
  },
});
