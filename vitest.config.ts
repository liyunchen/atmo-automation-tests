import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "navos-2.0-auto-cases",
    include: ["specs/**/*.spec.ts"],
    environment: "node",
    setupFiles: ["fixtures/env.ts"],
    testTimeout: 60_000,
    reporters: ["default"],
  },
});
