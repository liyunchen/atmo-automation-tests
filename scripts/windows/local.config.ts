import { defineConfig } from 'vitest/config';
export default defineConfig({test:{include:['scripts/windows/local-check.test.ts'],testTimeout:20000}});
