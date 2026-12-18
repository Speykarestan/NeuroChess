# NeuroChess for computer practice

A Persian-language React and TypeScript extension for desktop Chromium browsers. It runs on [Chess.com computer practice](https://www.chess.com/play/computer) using the local NeuroChess engines. It reads a standard chess board and leaves all moves to you.

## Install

1. From the project root start the local services with `docker compose up -d --build`. Wait for `neurochess-api` to become healthy.
2. If the compiled folder is missing, use Node 24 and run `npm ci` followed by `npm run build` inside `apps/extension`.
3. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave. Enable **Developer mode**, choose **Load unpacked** and select `apps/extension/.output/chrome-mv3`. If starting with the ZIP, extract it first and select the directory containing `manifest.json`.
4. Run the following in a private terminal at the project root.

```sh
docker compose exec -T neurochess-api cat /keys/operator
```

5. Open the extension popup, enter the operator key, set both ratings and connect. Keep the key private. The popup requires the operator role. The default local API port is 8080. The optional port setting must refer to your own NeuroChess service.
6. Open or reload the computer practice page and start a standard game. Reload the page after updating the extension as well.

## Use

- Tap **Ctrl** by itself to toggle the overlay. Hold **Ctrl** for a temporary view when the overlay is off. Release to hide it. **Esc** dismisses the overlay. The popup also has a toggle. Shortcuts leave text fields and browser commands alone.
- The bottom color is always yours. Rotating the board changes the evaluation perspective. Positive scores favor you. The bar shows the Stockfish win, draw and loss estimates. The gray section represents draws. A signed M indicates mate distance.
- On your turn the numbered arrows follow the top Stockfish lines. Gold is first, turquoise second and lilac third. The board may have fewer than three legal moves. When the computer is thinking, only the evaluation and any available last-move feedback remain.
- The percentage estimates how often a player with the chosen rating would select that move according to Maia 2. All legal moves contribute to the distribution, so the three percentages can add up to less than 100%. These values cannot identify who made a move.
- Ratings default to 1500 and accept 400 through 3000. Ratings from different chess pools can differ. The estimate depends on the active model.
- A session expires after an hour, a browser restart or an API restart. Reconnect in the popup. Only ratings and port persist. The operator key is used for the exchange and the session token stays in browser session storage.

## Troubleshooting

Open the computer practice URL directly after installing. If there is no identifiable board, make sure standard computer practice is open and refresh the tab. The extension relies on the site's current board and move-list markup. It has no competitive mode. The local API receives only the initial FEN, moves, observed piece placement, bottom side and ratings.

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

The browser test uses a disposable profile, local board markup and the real loopback backend. It intercepts the practice URL locally, so it needs no chess account. Optional `NC_BOARD_FIXTURE` selects a local board-only HTML fragment. Keep any personal page exports outside version control.
