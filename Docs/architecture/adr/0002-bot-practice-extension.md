# 0002 · Read-only computer practice

Accepted for standard chess against a computer on 18 December 2026. Updates the board boundary in [ADR 0001](0001-local-runtime.md).

## Scope

The requested practice page has a specific computer board and move list. The [Chess.com Fair Play Policy](https://www.chess.com/legal/fair-play) distinguishes games against computer bots from games against people. The product limits this integration to the computer practice route, an exact HTTPS origin, a top-level document and a single recognized board. There is no move submission, click simulation, account integration or support for competitive play.

## Implementation

- A separately built React and TypeScript Manifest V3 extension bundles its scripts. The content script reads the board and move list in an isolated world. The user explicitly opens the overlay. Pointer events pass through to the board. A shadow root isolates styles. The extension measures the displayed board and maps the bottom orientation onto the SVG.
- A legal replay preserves the turn, special moves and repetition history. When move text is missing the tracker accepts a legal transition, including a unique two-ply change. It can also resume from a matching full FEN. When the history cannot be reconstructed the popup offers manual synchronization.
- The popup alone can change settings or exchange the operator key. The service worker validates origin, sender, frame and typed messages. It only calls fixed paths on 127.0.0.1, rejects redirects and omits credentials such as cookies. Only the session token and expiry are held in restricted session storage. Persistent storage holds two ratings and a port. No account data, URLs or page HTML enter the API.
- The API replays the line independently and verifies the visible placement. The existing bounded Stockfish pool and Maia runtime evaluate it within the configured budget. The endpoint creates no persistent game or report. The human policy describes move selection at a given rating. It provides no authorship classification.
- Pending requests are cancelled when superseded. Before displaying an analysis the client checks its generation, the visible position, the active tab state and orientation. Failures are shown explicitly. A change to the host markup can require an adapter update.

## Verification

Run the [extension checks](../../../apps/extension/README.md#development) and the [training position checks](../API.md#training-positions). Automated browser checks use a local replica and an isolated browser profile. Real account sessions and live competitive pages are outside the test scope.
