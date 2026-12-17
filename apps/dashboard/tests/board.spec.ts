import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
test("sign in, train, analyze and check mobile navigation", async ({
  page,
}) => {
  test.setTimeout(180000);
  const key = process.env.NC_TEST_KEY_FILE
    ? readFileSync(process.env.NC_TEST_KEY_FILE, "utf8").trim()
    : execFileSync(
        "docker",
        ["compose", "exec", "-T", "neurochess-api", "cat", "/keys/admin"],
        { encoding: "utf8" },
      ).trim();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto(process.env.NC_TEST_ORIGIN || "http://127.0.0.1:3000");
  await page.getByLabel("Access key").fill(key);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Engine ready")).toBeVisible({ timeout: 30000 });
  if (process.env.NC_SCREENSHOTS)
    await page.screenshot({ path: "../../.work/overview.png" });
  await page.getByRole("button", { name: "Open training board" }).click();
  await page.getByRole("button", { name: "Start game" }).click();
  await page.getByLabel("UCI move").fill("e2e4");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText(/^Depth /)).toBeVisible({ timeout: 25000 });
  if (process.env.NC_SCREENSHOTS)
    await page.screenshot({ path: "../../.work/board.png" });
  await page.getByRole("button", { name: "Resign" }).click();
  await page.getByRole("button", { name: "Analyze game" }).click();
  await page.getByRole("button", { name: "Analyze moves" }).click();
  await expect(page.getByText("Move report")).toBeVisible({ timeout: 30000 });
  for (const name of [
    "Opening Explorer",
    "Engine Configuration",
    "Behavior Profiles",
    "Rating Profiles",
    "Models",
    "Datasets",
    "Processing Jobs",
    "Calibration",
    "Benchmarks",
    "System Health",
    "Settings",
  ]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(
      page.getByRole("heading", { name, exact: true, level: 1 }),
    ).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open menu" }).click();
  await page
    .getByRole("button", { name: "Training Board", exact: true })
    .click();
  await expect(page.getByText("New game")).toBeVisible();
  if (process.env.NC_SCREENSHOTS)
    await page.screenshot({ path: "../../.work/mobile.png", fullPage: true });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});
