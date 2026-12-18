# NeuroChess for computer practice and game analysis

A Persian-language React and TypeScript extension for desktop Chromium browsers. It supports [Chess.com computer practice](https://www.chess.com/play/computer) and standard chess boards at `https://www.chess.com/game/<number>` using the local NeuroChess engines. It leaves all moves to you.

The extension can display analysis before a final score appears. Only use it where engine assistance is permitted. [Chess.com's Fair Play Policy](https://www.chess.com/legal/fair-play) prohibits engine analysis during games against other people.

## Install

1. From the project root start the local services with `docker compose up -d --build`. Wait for `neurochess-api` to become healthy.
2. If the compiled folder is missing, use Node 24 and run `npm ci` followed by `npm run build` inside `apps/extension`.
3. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave. Enable **Developer mode**, choose **Load unpacked** and select `apps/extension/.output/chrome-mv3`. If starting with the ZIP, extract it first and select the directory containing `manifest.json`.
4. If you have configured a local operator key as described below, the extension connects automatically. For manual login, run the following in a private terminal at the project root.

```sh
docker compose exec -T neurochess-api cat /keys/operator
```

5. Open the extension popup, enter the operator key if needed, set both ratings and connect. Keep the key private. The popup requires the operator role. The default local API port is 8080. The optional port setting must refer to your own NeuroChess service.
6. Open a supported board. After a rebuild, reload the extension in the browser's extension manager and refresh the game tab.

## Local automatic login

For an unpacked build, copy `.env.example` to `apps/extension/.env`, set `NEUROCHESS_OPERATOR_KEY` to your operator key and set `NEUROCHESS_API_PORT` to the same loopback port as the popup. Use a dedicated file with just these settings. Run `npm run build` inside `apps/extension`.

The local build links the private file as `operator.local.env`. The service worker reads it at runtime for the configured port only. On Windows the link may be a hard link. In-place edits take effect on the next login. If an editor replaces the file, or if you delete it, rebuild to refresh or remove the link. Treat the unpacked folder as private because the linked file contains the plaintext key. For distribution use only the archive from `npm run zip`, which excludes the file. The ZIP supports manual login.

The worker requests an operator session on first use and renews it after expiry. If a local API restart invalidates the session, the worker retries the request once with a fresh session. Explicit logout pauses automatic login across browser restarts until you reconnect from the popup. The extension stores only the short-lived token in browser session storage.

## Use

- Tap **Ctrl** by itself to toggle the overlay. Hold **Ctrl** for a temporary view when the overlay is off. Release to hide it. **Esc** dismisses the overlay. The popup also has a toggle. Shortcuts leave text fields and browser commands alone.
- The bottom color is always yours. Rotating the board changes the evaluation perspective. Positive scores favor you. The bar shows the Stockfish win, draw and loss estimates. The gray section represents draws. A signed M indicates mate distance.
- On your turn the numbered arrows follow the top Stockfish lines. Gold is first, turquoise second and lilac third. The board may have fewer than three legal moves. On the other side's turn, only the evaluation and any available last-move feedback remain.
- The percentage estimates how often a player with the chosen rating would select that move according to Maia 2. All legal moves contribute to the distribution, so the three percentages can add up to less than 100%. These values cannot identify who made a move.
- Ratings default to 1500 and accept 400 through 3000. Ratings from different chess pools can differ. The estimate depends on the active model.

## Automatic history

Tracking starts as soon as the board is available and continues while the overlay is hidden. The online lobby only listens for navigation to a numeric game URL. **Ctrl** still controls display and engine requests. The popup shows the current half-move count. The extension keeps the starting FEN and legal moves for up to 50 recent numeric game IDs in local extension storage. Computer practice has no stable game ID and uses tab-scoped session storage. Rewinding a game preserves later moves.

When a board is replaced or refreshed, the tracker compares the visible pieces with the saved line, the score sheet and any move list in the opening explorer link. It can recover a unique one- or two-ply transition without notation. No page HTML, player details or credentials are stored in the game history. If all sources are missing or disagree, open **Moves** or supply a full FEN to resume.

## Game pages

On a numeric game URL, **Ctrl** toggles the overlay when the board is ready. If the board is loading or a result or pause dialog covers it, the toolbar badge shows **…** and the overlay opens when the board becomes available. Tap **Ctrl** again or press **Esc** to cancel. Changing games clears the previous overlay and any pending request.

A checkmated position shows a result and no arrows. Choose **Previous Move** to see candidate moves from the preceding position. Open the **Moves** tab to help restore the exact move history. A self-analysis link is optional. If it points to a different game after switching boards, refresh the tab. No game identifiers are sent to the local engines.

## Troubleshooting

Open a supported URL directly after installing. The extension relies on the site's current board and move-list markup. The local API receives only the initial FEN, moves, observed piece placement, bottom side and ratings.

For a game already in progress, the extension tries to replay the move list and compare it with the visible pieces. If the side to move or move history cannot be recovered, use the popup to enter a full six-field FEN for the visible board. Verify the side to move, castling rights and en passant square. A manually supplied position starts a new history for repetition and last-move analysis. A mismatched board is rejected.

## Development

Run from this directory. The type checks use the repository's checked-in OpenAPI declarations without requiring dashboard dependencies.

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run zip
```

With the local stack running, execute `python tests/coach.py` from the repository root. From the extension directory run `npx playwright install chromium` and `npm run test:browser`. Alternatively set `NC_CHROMIUM` to a Chromium executable that supports unpacked extension loading.

The browser test uses a disposable profile, local board markup and the real loopback backend. It intercepts practice and game URLs locally, so it needs no chess account. Optional `NC_BOARD_FIXTURE` selects a local board-only HTML fragment. Keep any personal page exports outside version control.
