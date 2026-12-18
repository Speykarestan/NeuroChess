# HTTP contract

The local API listens on [port 8080](http://localhost:8080/swagger-ui). Its browsable route and schema reference uses the generated [OpenAPI document](http://localhost:8080/openapi.json). The dashboard proxies the same paths. Generate the contract offline with `cargo run -p api -- schema` and refresh the checked-in TypeScript declarations with `npm run schema` after writing the JSON to `target/openapi.json`.

## Authentication

Read a role secret locally with `docker compose exec neurochess-api cat /keys/admin`. For lower privilege select operator or viewer. Supply this key as Authorization Bearer on POST /api/v1/sessions. Supply the returned one-hour bearer token on subsequent calls. DELETE the session to revoke it. The scrape endpoint uses a separate metrics key. Liveness, readiness and schema are public on loopback.

| Route under /api/v1 | Method | Purpose |
| --- | --- | --- |
| health, ready | GET | Process and dependency checks, also available at root |
| sessions | POST, DELETE | Exchange a role key, revoke the current session |
| status, metrics | GET | JSON dashboard telemetry and Prometheus exposition |
| config | GET, PUT | Read and replace versioned engine settings. Only an administrator can save. |
| models | GET | Prepared variants, active graph checksum, CPU runtime and parity |
| profiles | GET, POST | Behavior and rating versions. Start with version zero and submit the latest version to edit. |
| openings | GET | Search a local opening line with q and offset |
| datasets | GET | Checksum-indexed Lichess months |
| jobs | GET, POST | Inspect jobs or queue a UUID and a validated dataset configuration |
| jobs/{id} | POST | pause, resume or cancel |
| games | GET, POST | Recent games or new timed game |
| games/{id} | GET, POST | Refresh a game, submit move, claim or resign with version |
| training/position | POST | Evaluate a standard training position and return up to three candidate moves for the bottom side |
| analysis | POST | Completed PGN classification with measured per-move evidence |
| calibration, benchmarks | POST | Run an admitted study and store the results |
| reports/{kind} | GET | History for analysis, calibration or benchmark |

List routes use limit and offset. The ordinary limit is 30, capped at 100. Openings return 50 lines. Jobs with the same UUID and input return the existing identity. Other mutations use optimistic versions where supported. After an interrupted study or creation, inspect recent records before retrying.

Requests have a 160 KiB ceiling and an X-Request-Id response header. Error bodies contain an error code. Invalid content is rejected with a client error, stale updates with 409, admission limits with 429, unavailability with 503, and deadlines with 504. The default HTTP deadline is six seconds. Configuration and discovery allow 35 seconds, analysis and benchmarks 120 seconds, and calibration 600 seconds. The move computation budget is separately limited to 50–900 ms.

Run `python tests/smoke.py` against the default stack to see an executable request sequence. It creates a training record and review. Use `--ingest` only when intentionally processing a real archive.

## Training positions

`POST /api/v1/training/position` requires an operator or administrator session. The following example describes a black player viewing the position after 1.e4.

```json
{
  "start": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "moves": ["e2e4"],
  "placement": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR",
  "bottom": "black",
  "rating": 1500,
  "opponent": 1500
}
```

The server validates the starting FEN, replays at most 512 UCI plies and checks the resulting piece placement against the observed board. Both ratings must be integers from 400 to 3000. Malformed positions and inconsistent histories return 422. No game or report is created.

The response contains the reconstructed FEN, side to play, result, model and engine configuration version. Positive centipawns (`cp`) or signed mate distance (`mate`) favor the bottom player. A non-null `bound` marks a lower or upper search bound. The optional `wdl` array gives Stockfish wins, draws and losses per thousand in that order, from the same perspective.

On the bottom player's turn, `choices` contains up to three legal engine lines with SAN, UCI, score and Maia probability over all legal moves. On the other turn, the evaluation remains available and the choices are empty. A terminal position has a result and no suggestions. When available, `last_played` evaluates the bottom player's most recent move against the position before that move. Use `python tests/coach.py` for executable examples.
