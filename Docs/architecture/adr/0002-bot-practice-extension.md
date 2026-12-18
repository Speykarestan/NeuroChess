# 0002 · Read-only computer practice and game analysis

Accepted for standard chess against a computer on 18 December 2026. Updates the board boundary in [ADR 0001](0001-local-runtime.md).

## Scope

The integration supports computer practice and numeric game pages on an exact HTTPS origin, a top-level document and a single recognized board. There is no move submission, click simulation or account integration. Users must restrict analysis to permitted contexts. The [Chess.com Fair Play Policy](https://www.chess.com/legal/fair-play) prohibits engine assistance during games against people.

Numeric game pages use the same board adapter during play and replay. A running clock, active play controls and missing scores have no bearing on board availability. A self-analysis link, when present, must match the game ID to guard against stale UI during navigation. The service worker verifies the originating document and checks the game ID against the current tab URL when available. This covers same-document navigation where the original sender URL can refer to an earlier game. The ID stays out of the API request. Replay follows the selected move and ignores timing elements even when they carry ply numbers.

A Ctrl tap can queue display while the board loads or a result or pause dialog is visible. The tab can still record the final move underneath a dialog. The queue is held in the content script and clears on cancellation, a game change, or page exit.

The extension listens for same-document navigation from the online lobby. No board tracking or analysis is allowed on the lobby route. The current top-level URL must identify a supported game before the worker accepts a history or analysis request from that document.

## Implementation

- A separately built React and TypeScript Manifest V3 extension bundles its scripts. The content script reads the board and move list in an isolated world. The user explicitly opens the overlay. Pointer events pass through to the board. A shadow root isolates styles. The extension measures the displayed board and maps the bottom orientation onto the SVG.
- A legal replay preserves the turn, special moves and repetition history. When move text is missing the tracker accepts a legal transition, including a unique two-ply change. It can also resume from a matching full FEN. When the history cannot be reconstructed the popup offers manual synchronization.
- Tracking runs independently of the overlay. The worker stores a starting FEN and up to 512 legal plies for each of the 50 most recent numeric game IDs. Computer practice uses per-tab session storage. Replacing a DOM node keeps the tracker intact. On reload, replay validates stored moves and compares the resulting pieces with the board. A partial list can extend a known prefix. The opening explorer URL can supply SAN locally and is never fetched.
- The popup alone can change settings, log out or restart automatic login. The worker validates origin, sender, frame and typed messages. It only calls fixed API paths on 127.0.0.1, rejects redirects and omits cookies. No account data, URLs or page HTML enter the API.
- The unpacked development build optionally links a dedicated, ignored extension environment file. The worker reads the operator key at runtime and restricts it to the configured port. The unpacked directory must remain private. Distribution archives omit this file. Sessions are held in restricted session storage and renewed on demand. A rejected session permits one retry. Explicit logout pauses automatic login. Neither the operator key nor the session token is available through the content script protocol.
- The API replays the line independently and verifies the visible placement. The existing bounded Stockfish pool and Maia runtime evaluate it within the configured budget. The endpoint creates no persistent game or report. The human policy describes move selection at a given rating. It provides no authorship classification.
- Pending requests are cancelled when superseded. Before displaying an analysis the client checks its generation, the visible position, the active tab state and orientation. Failures are shown explicitly. A change to the host markup can require an adapter update.

## Verification

Run the [extension checks](../../../apps/extension/README.md#development) and the [training position checks](../API.md#training-positions). Automated browser checks use a local replica and an isolated browser profile. Real account sessions and live competitive pages are outside the test scope.
