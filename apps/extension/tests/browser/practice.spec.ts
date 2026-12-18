import { test, expect, chromium, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { runtimeFile } from "../../src/runtime";
import path from "node:path";
import { Chess } from "chess.js";

const dist = path.resolve(".output/chrome-mv3");
const automatic = existsSync(path.join(dist, runtimeFile));
const pageUrl = "https://www.chess.com/play/computer";
function boardMarkup() {
  if (process.env.NC_BOARD_FIXTURE)
    return readFileSync(process.env.NC_BOARD_FIXTURE, "utf8");
  return (
    '<wc-chess-board class="board" id="board-play-computer">' +
    pieces(new Chess()) +
    "</wc-chess-board>"
  );
}
function pieces(game: Chess) {
  return game
    .board()
    .flatMap((row, y) =>
      row.map((p, x) =>
        p
          ? `<div class="piece ${p.color}${p.type} square-${x + 1}${8 - y}"></div>`
          : "",
      ),
    )
    .join("");
}
function fixture(
  content = "<main>" +
    boardMarkup() +
    '</main><wc-simple-move-list board-id="board-play-computer"></wc-simple-move-list><input aria-label="chat">',
) {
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
    ${rules}${glyphs}</style>${content}`;
}
async function checkReview(page: Page, popup: Page) {
  // Only moves are needed to reproduce a score sheet. Never load a full page export.
  const game = new Chess();
  for (const san of (
    process.env.NC_REVIEW_MOVES ?? "e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#"
  ).split(/\s+/))
    game.move(san);
  expect(game.isCheckmate()).toBe(true);
  const history = game.history();
  const final = pieces(game);
  const winning = game.undo()!;
  const before = pieces(game);
  const nodes = history
    .map((san, i) => {
      const text = san.replace(
        /^([KQRBN])/,
        '<span data-figurine="$1"></span> ',
      );
      return `<div class="node main-line-ply" data-node="0-${i}"><span class="node-highlight-content${i === history.length - 1 ? " selected" : ""}">${text} </span></div>
      <div data-move-list-el="timestamp" data-ply="${i + 1}">2.2s</div>`;
    })
    .join("");
  const html =
    fixture(`<main id="board-layout-main"><div id="board-layout-chessboard" style="position:relative">
    <wc-chess-board class="board board-disabled" id="board-single">${final}</wc-chess-board>
    <div class="game-over-modal-shell-container">Game over</div></div></main>
    <div id="board-layout-sidebar">
      <wc-mode-swap-move-list board-id="board-single"><wc-simple-move-list board-id="board-single">
      ${nodes}<div class="main-line-row move-list-row result-row"><span class="game-result">1-0 </span></div>
      </wc-simple-move-list></wc-mode-swap-move-list>
      <div class="game-icons-container-component"><a href="/analysis/game/live/123456789012?tab=analysis">Self Analysis</a></div>
    </div>`);
  const url = "https://www.chess.com/game/123456789012";
  await page.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: html }),
  );
  await page.goto(url);
  const panel = page.locator("neurochess-practice .panel");
  const arrows = page.locator("[data-rank]");
  const badge = () =>
    popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({
        currentWindow: true,
        active: true,
      });
      return chrome.action.getBadgeText({ tabId: tab!.id! });
    });
  const inspect = () =>
    popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({
        currentWindow: true,
        active: true,
      });
      return chrome.tabs.sendMessage(tab!.id!, { type: "inspect" });
    });
  await expect
    .poll(inspect)
    .toMatchObject({ waitReason: "dialog", queued: false });
  await page.keyboard.press("Control");
  await expect.poll(badge).toBe("…");
  await expect(panel).toHaveCount(0);
  await page
    .locator(".game-over-modal-shell-container")
    .evaluate((n) => ((n as HTMLElement).style.display = "none"));
  await expect(panel).toContainText("پایان بازی");
  await expect.poll(badge).toBe("");
  await expect(panel).toContainText(winning.san);
  await expect(arrows).toHaveCount(0);
  await page.evaluate((before) => {
    const items = document.querySelectorAll(".node-highlight-content");
    items[items.length - 1]!.classList.remove("selected");
    items[items.length - 2]!.classList.add("selected");
    document.querySelector("#board-single")!.innerHTML = before;
  }, before);
  await expect(panel).toContainText("تحلیل بازی");
  await expect(arrows).toHaveCount(3);
  await expect(page.locator('[data-rank="1"]')).toHaveAttribute(
    "data-move",
    winning.lan,
  );
  await capture(page, "review");
  // The score and move list can disappear when opening another sidebar tab.
  await page.evaluate(() => {
    document.querySelector("wc-mode-swap-move-list")!.remove();
  });
  await expect.poll(inspect).toMatchObject({ present: true, active: true });
  await expect(arrows).toHaveCount(3);
  // A previous game's analysis shortcut must not leak its board into a new tab state.
  await page.evaluate(() =>
    window.history.pushState(null, "", "/game/123456789013"),
  );
  await expect(panel).toHaveCount(0);
  await expect
    .poll(inspect)
    .toMatchObject({ waitReason: "loading", active: false, queued: false });

  // The next board is in progress, with neither a result nor a review link.
  const opening = new Chess();
  opening.move("e4");
  opening.move("e5");
  await page.evaluate((placement) => {
    const board = document.querySelector("#board-single")!;
    board.classList.remove("board-disabled");
    board.innerHTML = placement;
    document.querySelector("main")!.setAttribute("data-clock-running", "true");
    document.querySelector("#board-layout-sidebar")!.innerHTML = `
      <wc-simple-move-list board-id="board-single">
        <div class="node main-line-ply" data-node="0-0">e4</div>
        <div class="node main-line-ply" data-node="0-1"><span class="node-highlight-content selected">e5</span></div>
      </wc-simple-move-list>
      <div class="game-icons-container-component">
        <button class="draw-button-component">Draw</button>
        <button class="resign-button-component">Resign</button>
      </div>`;
  }, pieces(opening));
  await expect.poll(inspect).toMatchObject({
    present: true,
    active: false,
    waitReason: null,
    queued: false,
  });
  await page.keyboard.press("Control+c");
  await expect(panel).toHaveCount(0);
  await page.keyboard.press("Control");
  await expect.poll(inspect).toMatchObject({ active: true, queued: false });
  await expect.poll(badge).toBe("");
  await expect(arrows).toHaveCount(3);
  await expect(panel.locator(".row strong").first()).toHaveText(/%/);
  await expect(panel.locator("[data-eval]")).not.toHaveText("—");
  await capture(page, "game");
  await page.evaluate(() => {
    document
      .querySelector(".wn.square-71")!
      .classList.replace("square-71", "square-63");
    document.querySelector(".selected")!.classList.remove("selected");
    document.querySelector("wc-simple-move-list")!.insertAdjacentHTML(
      "beforeend",
      `
      <div class="node main-line-ply" data-node="0-2"><span class="node-highlight-content selected"><span data-figurine="N"></span> f3</span></div>
      <div class="result-row"><span class="game-result">*</span></div>`,
    );
  });
  await expect(panel).toContainText("نوبت حریف");
  await expect(arrows).toHaveCount(0);
  await page.keyboard.press("Control");
  await expect(panel).toHaveCount(0);
  const savedPlies = () =>
    popup.evaluate(async () => {
      const data = await chrome.storage.local.get("games");
      if (!Array.isArray(data.games)) return null;
      return data.games.find((g: { id: string }) => g.id === "123456789013")
        ?.moves.length;
    });
  await expect.poll(savedPlies).toBe(3);
  // Continue tracking with the overlay closed, sidebar removed and board replaced.
  opening.move("Nf3");
  opening.move("Nc6");
  await page.evaluate((html) => {
    document.querySelector("wc-simple-move-list")!.remove();
    const board = document.querySelector("#board-single")!;
    const replacement = board.cloneNode(false) as Element;
    replacement.innerHTML = html;
    board.replaceWith(replacement);
  }, pieces(opening));
  await expect.poll(savedPlies).toBe(4);
  await expect(panel).toHaveCount(0);
  const htmlWithoutList = fixture(
    `<main><wc-chess-board id="board-single">${pieces(opening)}</wc-chess-board></main>`,
  );
  await page.route("https://www.chess.com/game/123456789013", (route) =>
    route.fulfill({ contentType: "text/html", body: htmlWithoutList }),
  );
  await page.reload();
  await expect
    .poll(inspect)
    .toMatchObject({ ply: 4, active: false, saveFailed: false });
  if (automatic) {
    // Simulate a backend restart without restarting any shared services.
    await popup.evaluate(async () => {
      await chrome.storage.session.set({
        auth: { port: 8080, until: Date.now() + 60000, token: "0".repeat(64) },
      });
    });
  }
  await page.keyboard.press("Control");
  await expect(arrows).toHaveCount(3);
  await expect(panel).toContainText("Nf3");
  await page.locator("#board-single").evaluate((n) => n.remove());
  await expect(panel).toHaveCount(0);
  await page.evaluate((html) => {
    document.querySelector("main")!.innerHTML =
      `<wc-chess-board id="board-single">${html}</wc-chess-board>`;
  }, pieces(opening));
  await expect(arrows).toHaveCount(3);
  await expect.poll(inspect).toMatchObject({ ply: 4, active: true });
  await page.keyboard.press("Escape");
  await page.route("https://www.chess.com/game/123456789014", (route) =>
    route.fulfill({ contentType: "text/html", body: htmlWithoutList }),
  );
  await page.goto("https://www.chess.com/game/123456789014");
  await expect.poll(inspect).toMatchObject({ present: true, active: false });
  await page.keyboard.press("Control");
  await expect(panel).toContainText("تاریخچه کافی نیست");
  await expect(arrows).toHaveCount(0);
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="board-layout-sidebar"><div class="eco-opening-component"><a href="/analysis/explorer?moveList=e4+e5+Nf3+Nc6">Explorer</a></div></div>',
    );
  });
  await expect(arrows).toHaveCount(3);
}
async function capture(page: Page, name: string) {
  if (process.env.NC_SCREENSHOTS)
    await page.screenshot({
      path: path.resolve("../../.work/ext-" + name + ".png"),
    });
}
test("strict manifest, bot practice, running games, replay and responsive geometry with real engines", async () => {
  const manifest = JSON.parse(
    readFileSync(path.join(dist, "manifest.json"), "utf8"),
  );
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.permissions).toEqual(["storage"]);
  expect(manifest.host_permissions).toEqual(["http://127.0.0.1/*"]);
  expect(manifest.externally_connectable).toBeUndefined();
  expect(manifest.content_scripts).toHaveLength(1);
  expect(manifest.content_scripts[0].matches.sort()).toEqual(
    [
      pageUrl,
      pageUrl + "?*",
      pageUrl + "/*",
      "https://www.chess.com/play/online",
      "https://www.chess.com/play/online?*",
      "https://www.chess.com/play/online/",
      "https://www.chess.com/play/online/?*",
      "https://www.chess.com/game/*",
    ].sort(),
  );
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
    if (automatic) {
      await expect(popup.getByText("متصل", { exact: true })).toBeVisible();
      await expect(popup.getByTestId("key")).toHaveCount(0);
      await popup.locator("form summary").click();
      await popup
        .getByRole("button", { name: "خروج و توقف اتصال خودکار" })
        .click();
      await expect(popup.getByTestId("key")).toBeVisible();
      await popup.reload();
      await expect(popup.getByTestId("key")).toBeVisible();
      await popup.getByRole("button", { name: "اتصال با کلید محلی" }).click();
    } else {
      await expect(popup.getByText("سرور آماده")).toBeVisible();
      const key = execFileSync(
        "docker",
        ["compose", "exec", "-T", "neurochess-api", "cat", "/keys/operator"],
        { encoding: "utf8" },
      ).trim();
      await popup.getByTestId("key").fill(key);
      await popup.getByRole("button", { name: "اتصال به سرور محلی" }).click();
    }
    await expect(popup.getByText("متصل", { exact: true })).toBeVisible();
    await capture(popup, "popup");
    if (automatic)
      await popup.evaluate(() => chrome.storage.session.remove("auth"));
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
    await page.evaluate(() =>
      window.history.pushState(null, "", "/game/live/123"),
    );
    await expect(panel).toHaveCount(0);
    await page.goto("https://www.chess.com/play/online");
    await page.keyboard.press("Control");
    await expect(page.locator("neurochess-practice")).toHaveCount(0);
    await page.evaluate((html) => {
      document.querySelector("main")!.innerHTML =
        `<wc-chess-board id="board-single">${html}</wc-chess-board>`;
    }, pieces(new Chess()));
    await page.evaluate(() =>
      window.history.pushState(null, "", "/game/123456789011"),
    );
    // No Ctrl, popup command or DOM mutation should be necessary to start tracking.
    await expect
      .poll(() =>
        popup.evaluate(async () => {
          const { games } = await chrome.storage.local.get("games");
          return (
            Array.isArray(games) && games.some((g) => g.id === "123456789011")
          );
        }),
      )
      .toBe(true);
    await expect(panel).toHaveCount(0);
    await checkReview(page, popup);
    expect(errors).toEqual([]);
  } finally {
    await c.close();
  }
});
