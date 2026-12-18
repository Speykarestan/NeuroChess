import { test, expect, chromium, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Chess } from "chess.js";

const dist = path.resolve(".output/chrome-mv3");
const pageUrl = "https://www.chess.com/play/computer";
function boardMarkup() {
  if (process.env.NC_BOARD_FIXTURE)
    return readFileSync(process.env.NC_BOARD_FIXTURE, "utf8");
  const pieces = new Chess()
    .board()
    .flatMap((row, y) =>
      row.map((p, x) =>
        p
          ? `<div class="piece ${p.color}${p.type} square-${x + 1}${8 - y}"></div>`
          : "",
      ),
    )
    .join("");
  return (
    '<wc-chess-board class="board" id="board-play-computer">' +
    pieces +
    "</wc-chess-board>"
  );
}
function fixture() {
  let rules = "";
  for (let x = 1; x <= 8; x++)
    for (let y = 1; y <= 8; y++) {
      rules += `.square-${x}${y}{left:${(x - 1) * 12.5}%;top:${(8 - y) * 12.5}%}.flipped .square-${x}${y}{left:${(8 - x) * 12.5}%;top:${(y - 1) * 12.5}%}`;
    }
  const glyphs = ["K", "Q", "R", "B", "N", "P"]
    .map(
      (piece, i) =>
        `.w${piece.toLowerCase()}::before{content:"${String.fromCodePoint(9818 + i)}";color:white;-webkit-text-stroke:1px #333}.b${piece.toLowerCase()}::before{content:"${String.fromCodePoint(9818 + i)}";color:#172130}`,
    )
    .join("");
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#262a2e;font-family:Arial,sans-serif;--s:min(85vh,96vw,660px)}
    main{display:grid;place-items:center;min-height:100vh}
    wc-chess-board{display:block;position:relative;width:var(--s);height:var(--s);background:conic-gradient(#829d64 25%,#eae8cf 0 50%,#829d64 0 75%,#eae8cf 0);background-size:25% 25%}
    .piece{position:absolute;width:12.5%;height:12.5%;display:grid;place-items:center;font:calc(var(--s)*.106)/1 "Segoe UI Symbol",serif}
    .coordinates,.arrows{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
    .coordinates{opacity:.55}
    ${rules}${glyphs}</style><main>${boardMarkup()}</main><wc-simple-move-list board-id="board-play-computer"></wc-simple-move-list><input aria-label="chat">`;
}
async function capture(page: Page, name: string) {
  if (process.env.NC_SCREENSHOTS)
    await page.screenshot({
      path: path.resolve("../../.work/ext-" + name + ".png"),
    });
}
test("strict manifest, authenticated bot practice, real engine and responsive geometry", async () => {
  const manifest = JSON.parse(
    readFileSync(path.join(dist, "manifest.json"), "utf8"),
  );
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.permissions).toEqual(["storage"]);
  expect(manifest.host_permissions).toEqual(["http://127.0.0.1/*"]);
  expect(manifest.externally_connectable).toBeUndefined();
  expect(manifest.content_scripts).toHaveLength(1);
  for (const match of manifest.content_scripts[0].matches)
    expect(match.startsWith(pageUrl)).toBe(true);
  const c = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    executablePath: process.env.NC_CHROMIUM || undefined,
    args: [
      "--disable-extensions-except=" + dist,
      "--load-extension=" + dist,
      "--no-first-run",
      "--disable-default-apps",
    ],
    viewport: { width: 1440, height: 900 },
  });
  try {
    const sw =
      c.serviceWorkers().find((w) => w.url().startsWith("chrome-extension:")) ??
      (await c.waitForEvent("serviceworker", {
        predicate: (w) => w.url().startsWith("chrome-extension:"),
        timeout: 15000,
      }));
    const origin = new URL(sw.url()).host;
    const popup = await c.newPage();
    await popup.setViewportSize({ width: 350, height: 570 });
    await popup.goto("chrome-extension://" + origin + "/popup.html");
    await expect(popup.getByText("سرور آماده")).toBeVisible();
    await capture(popup, "popup");
    const key = execFileSync(
      "docker",
      ["compose", "exec", "-T", "neurochess-api", "cat", "/keys/operator"],
      { encoding: "utf8" },
    ).trim();
    await popup.getByTestId("key").fill(key);
    await popup.getByRole("button", { name: "اتصال به سرور محلی" }).click();
    await expect(popup.getByText("متصل", { exact: true })).toBeVisible();
    const page = await c.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Fulfill all site requests locally. No account, external move or real game is involved.
    const html = fixture();
    await page.route("https://www.chess.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: html }),
    );
    await page.goto(pageUrl);
    const arrows = page.locator("[data-rank]");
    const panel = page.locator("neurochess-practice .panel");
    const board = page.locator("#board-play-computer");
    await page.waitForTimeout(600);
    await page.keyboard.press("Control+c");
    await expect(panel).toHaveCount(0);
    await page.keyboard.press("Control");
    await expect(arrows).toHaveCount(3);
    await expect(panel.locator(".row strong").first()).toHaveText(/%/);
    await expect(panel).toContainText("شما · سفید");
    await expect(panel.locator("[data-eval]")).not.toHaveText("—");
    await expect(panel).toHaveAttribute("data-mode", "side");
    await capture(page, "wide");
    expect(
      await page.evaluate(
        () =>
          document
            .elementFromPoint(innerWidth / 2, innerHeight / 2)
            ?.closest("wc-chess-board")?.id,
      ),
    ).toBe("board-play-computer");
    for (const [width, height] of [
      [390, 844],
      [320, 568],
      [844, 390],
      [460, 460],
      [2560, 1440],
      [1200, 820],
    ] as const) {
      await page.setViewportSize({ width, height });
      if (process.env.NC_SCREENSHOTS) {
        await page.waitForTimeout(180);
        await capture(page, String(width));
      }
      await expect
        .poll(async () => {
          const b = await board.boundingBox(),
            s = await page.locator("[data-nc-arrows]").boundingBox(),
            p = await panel.boundingBox();
          return (
            !!b &&
            !!s &&
            !!p &&
            Math.abs(b.width - s.width) < 1 &&
            Math.abs(b.x - s.x) < 1 &&
            Math.abs(b.y - s.y) < 1 &&
            p.x >= 0 &&
            p.x + p.width <= width &&
            p.y >= 0 &&
            p.y + p.height <= height
          );
        })
        .toBe(true);
      if (width === 390) await capture(page, "narrow");
    }
    await page
      .locator(".wp.square-52")
      .evaluate((n) => n.classList.replace("square-52", "square-54"));
    await expect(panel).toContainText("نوبت حریف");
    await expect(arrows).toHaveCount(0);
    await expect(panel).toContainText("e4");
    await board.evaluate((n) => n.classList.add("flipped"));
    await expect(arrows).toHaveCount(3);
    await expect(panel).toContainText("شما · سیاه");
    await capture(page, "flipped");
    const pawn = page.locator(".bp.square-57");
    await pawn.evaluate((n) => n.classList.add("dragging"));
    await expect(panel).toHaveCount(0);
    await pawn.evaluate((n) => n.classList.remove("dragging"));
    await expect(arrows).toHaveCount(3);
    await page.evaluate(() => {
      const modal = document.createElement("div");
      modal.id = "game-over-modal";
      modal.append(document.createElement("div"));
      document.body.append(modal);
    });
    await expect(panel).toHaveCount(0);
    await page.locator("#game-over-modal").evaluate((n) => n.remove());
    await expect(arrows).toHaveCount(3);
    await page.evaluate(() => {
      document
        .querySelector(".bp.square-57")!
        .classList.replace("square-57", "square-55");
      document
        .querySelector(".wn.square-71")!
        .classList.replace("square-71", "square-63");
    });
    await expect(panel).toContainText("e5");
    await expect(arrows).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await page.keyboard.down("Control");
    await expect(arrows).toHaveCount(3);
    await page.keyboard.up("Control");
    await expect(panel).toHaveCount(0);
    await page.locator("input").focus();
    await page.keyboard.press("Control");
    await expect(panel).toHaveCount(0);
    await page.locator("input").evaluate((n) => n.blur());
    await page.keyboard.press("Control");
    await page.evaluate(() => history.pushState(null, "", "/game/live/123"));
    await expect(panel).toHaveCount(0);
    await page.goto("https://www.chess.com/play/online");
    await page.keyboard.press("Control");
    await expect(page.locator("neurochess-practice")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await c.close();
  }
});
