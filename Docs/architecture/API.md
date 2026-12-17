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
| analysis | POST | Completed PGN classification with measured per-move evidence |
| calibration, benchmarks | POST | Run an admitted study and store the results |
| reports/{kind} | GET | History for analysis, calibration or benchmark |

List routes use limit and offset. The ordinary limit is 30, capped at 100. Openings return 50 lines. Jobs with the same UUID and input return the existing identity. Other mutations use optimistic versions where supported. After an interrupted study or creation, inspect recent records before retrying.

Requests have a 160 KiB ceiling and an X-Request-Id response header. Error bodies contain an error code. Invalid content is rejected with a client error, stale updates with 409, admission limits with 429, unavailability with 503, and deadlines with 504. The default HTTP deadline is six seconds. Configuration and discovery allow 35 seconds, analysis and benchmarks 120 seconds, and calibration 600 seconds. The move computation budget is separately limited to 50–900 ms.

Run `python tests/smoke.py` against the default stack to see an executable request sequence. It creates a training record and review. Use `--ingest` only when intentionally processing a real archive.
