# System design

The Axum process owns online play. A separate Rust process consumes approved archives. Both ship in one release image. The React dashboard has its own build and reaches the API through its same-origin Nginx route. The optional [practice and analysis extension](adr/0002-bot-practice-extension.md) uses a Manifest V3 service worker to call the loopback API. On numeric game pages it can analyze a visible board on request regardless of game status.

```mermaid
flowchart LR
    Browser --> Nginx --> Axum
    Axum --> Runtime
    Runtime --> Maia[Maia 2 CPU]
    Runtime --> UCI[Stockfish pool]
    Runtime --> Moka --> Redis
    Axum --> PostgreSQL
    Worker --> PostgreSQL
    Worker --> Lichess
    Worker --> Parquet
    Worker --> ClickHouse
    Worker --> Offline[Dedicated Stockfish]
    Grafana --> Prometheus --> Axum
```

## Boundaries

| Crate | Responsibility |
| --- | --- |
| chess-core | Shakmaty positions, PGN, opening lookup, behavior, timing, statistics and classification |
| stockfish-pool | UCI lifecycle, exclusive search, response parsing and recovery |
| maia-runtime | ONNX session and reference checks |
| persistence | SQLx, migration and access roles, Redis adapter and log setup |
| engine-orchestrator | Runtime snapshots, candidate selection, analysis, dataset specifications |
| api | Composition, transport, user sessions, dashboard operations and metrics |
| dataset-processor | Streaming PGN ingestion, filters, offline scoring, analytical writes |

Domain functions have no database, network or Tokio dependency. Closely related functions live in modules to avoid empty crates. The training request owns a snapshot of the active runtime throughout a search. Configuration writes are serialized locally and version-checked in PostgreSQL. The initial deployment supports one API process and a single worker. Long-running online studies share a one-permit admission gate. Offline ingestion has a separate engine and container CPU budget.

## Startup and operations

Compose first creates random credentials and writable data directories. Model preparation and database initialization can run independently. A one-shot migration creates the schema and grants the runtime roles. Readiness requires a working database and a loaded runtime with at least one healthy engine. Redis and ClickHouse have separate status indicators. The dashboard starts after API readiness.

See [deployment rationale](adr/0001-local-runtime.md), [storage](DATABASE.md), [security](SECURITY.md), [runtime](ENGINE.md), [data](DATA_PIPELINE.md), [cache](CACHE.md), [API](API.md) and [measurement](PERFORMANCE.md).
