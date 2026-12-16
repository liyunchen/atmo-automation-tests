import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["model-menu.test.ts", "mac-profile.test.ts", "web-profile.test.ts"], testTimeout: 15000 },
});
