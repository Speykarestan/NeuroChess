import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests",
  workers: 1,
  use: {
    channel: process.env.NC_BROWSER,
    viewport: { width: 1440, height: 940 },
    actionTimeout: 20000,
  },
  expect: { timeout: 12000 },
  reporter: "list",
});
