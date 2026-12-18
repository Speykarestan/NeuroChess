import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/browser",
  timeout: 100000,
  expect: { timeout: 12000 },
  workers: 1,
  reporter: "list",
});
