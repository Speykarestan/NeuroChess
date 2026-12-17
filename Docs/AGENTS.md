NeuroChess — Engineering Instructions
Repository: https://github.com/Speykarestan/NeuroChess

These instructions apply to the entire repository. More specific AGENTS.md files may refine local conventions but must not weaken security, correctness, or fair-use requirements.
1. Agent workflow
- MUST read this file, README.md, relevant architecture documents, and existing code before implementation. Missing documents are not evidence of implemented functionality.
- Inspect existing interfaces, migrations, tests and dependencies. Reuse working components; do not create parallel implementations.
- Define acceptance criteria and identify affected boundaries before editing. Prefer small, reviewable changes.
- Do not silently change public contracts, schemas, security policies or infrastructure. Record significant decisions in docs/architecture/adr/.
- Never fabricate benchmark results, test results, dataset statistics, model availability or implementation status.
- Run relevant tests, formatting and lint checks; report commands, results, limitations and remaining risks. Never claim a test passed if it was not run.
- Do not push, deploy, delete data, rotate secrets or execute destructive migrations without explicit authorization.
2. Product boundaries
NeuroChess is a rating-conditioned chess simulation platform for independent training boards, authorized bot matches, research and post-game analysis. Do not implement covert assistance, automatic moves on third-party competitive sites, anti-cheat evasion, or disguised competitive automation. The browser extension must be restricted to authorized training and analysis contexts. Human-like behavior is intended to improve training realism.
3. Architecture
Use a Rust-first modular monolith for online inference and an isolated offline dataset worker. Keep the dashboard and extension independently buildable. Do not introduce microservices without an ADR and measured need.
```mermaid
flowchart TD
  UI[Dashboard / Authorized Training Extension] --> API[Axum API]
  API --> APP[Application / Orchestrator]
  APP --> DOMAIN[Chess and Behavior Domain]
  APP --> PORTS[Runtime Ports]
  PORTS --> MAIA[Maia ONNX Adapter]
  PORTS --> SF[Stockfish UCI Adapter]
  PORTS --> L1[Bounded Local Cache]
  PORTS --> L2[Redis]
  PORTS --> PG[PostgreSQL]
  WORKER[Offline Dataset Worker] --> RAW[PGN / Parquet]
  WORKER --> CH[ClickHouse]
  WORKER --> PG
```
Dependency rules
- Domain: pure chess rules, behavior profiles, classification and invariants; no HTTP, SQL, Redis or runtime-specific dependencies.
- Application: use cases, orchestration, deadlines and ports. Depend on domain abstractions.
- Infrastructure: UCI, ONNX, persistence, cache, telemetry and external adapters implement application ports.
- API: authentication, DTO validation, authorization, error mapping and transport only.
- Composition root: configuration, dependency wiring, lifecycle and shutdown.
- Offline workers must not share latency-sensitive executor pools or unbounded CPU/memory resources with online inference.
- Avoid circular dependencies, generic utility dumping grounds and premature abstractions. Use workspace dependencies and explicit module visibility.
Technology baseline
Rust stable (Edition 2024), Axum, Tokio, Shakmaty, Serde, tracing, Rayon, ort/ONNX Runtime, Stockfish UCI, PostgreSQL, Redis, ClickHouse, Parquet, Polars, React/TypeScript/Vite, Tailwind/shadcn, WXT/MV3, Docker Compose, OpenAPI, Prometheus/Grafana. Verify compatibility, maintenance and licenses before pinning dependencies. Python is permitted for model export/training tooling, not required in the production API runtime.
4. Rust standards
- Pin the toolchain and commit Cargo.lock. Use workspace-wide lint and dependency configuration.
- Use typed IDs, enums, newtypes and explicit units (Duration, milliseconds, centipawns). Avoid primitive obsession and unchecked numeric conversions.
- Use Result and typed domain errors; thiserror for libraries, anyhow only at application/tool boundaries where appropriate.
- No unwrap/expect/panic in request paths. Document justified invariant assertions. No unsafe without a reviewed ADR and safety proof.
- Prefer ownership and borrowing over unnecessary cloning. Avoid global mutable state and locks across await points.
- Keep CPU-bound search/inference off Tokio executor threads; use dedicated bounded workers or spawn_blocking with explicit admission limits. Cancellation of a Tokio task does not automatically stop native computation.
- Use monotonic clocks for deadlines and UTC for persisted timestamps. Propagate cancellation and tracing context.
- Validate FEN, PGN, legal moves, side to move, castling and en passant; preserve repetition history when relevant. Never trust a model-generated move without legality validation.
5. Engine and model runtime
- Load models once at startup; verify checksums, model version, tensor shape, encoding, legal move mapping and numerical parity against the reference implementation before enabling inference.
- Use bounded pre-warmed Stockfish process pools with exclusive leases. One in-flight search per UCI process. Complete handshake, readiness checks and option setup before leasing.
- Apply explicit resource limits to engine threads, hash memory, inference threads and worker counts. Avoid CPU oversubscription across ONNX, Rayon and Stockfish.
- On cancellation or timeout, stop the search and drain the UCI response before reuse; kill and replace unhealthy or desynchronized workers. Never return stale results from a previous lease.
- Use iterative deepening and configurable deadlines in the independent training environment. Return a legal, validated fallback or a typed unavailable result if no valid result exists. Do not claim a depth was completed without evidence.
- Keep model selection, chess evaluation, behavior configuration and time management independently testable. Do not silently substitute models or report fabricated classifications.
- Version rating profiles, model artifacts and classification definitions. Treat ELO as rating-pool and time-control dependent. Validate behavior on held-out human games; report uncertainty and sample sizes. Do not force move-quality quotas or guaranteed outcomes per game.
6. Cache architecture and Redis
Ownership and layers
Layer	Responsibility	Rule
L0	Engine-owned transposition tables	Bounded by engine hash configuration; not Redis
L1	Process-local cache (e.g. Moka)	Bounded by weight/bytes and TTL; immutable versioned artifacts
L2	Redis	Shared cache, ephemeral coordination and rate limits
Source of truth	PostgreSQL / versioned artifacts	Durable configuration, profiles and metadata
Analytics	ClickHouse / Parquet	Offline aggregation; never a required inference hot-path dependency
- Prefer local memory for frequently used immutable model metadata and profile snapshots. Load and validate snapshots before publishing them atomically.
- Use cache-aside for shared derived data: lookup, compute/read on miss, populate with bounded TTL. Do not cache failures indiscriminately.
- Cache only deterministic, reusable computations. Do not cache sampled final moves or mutable session decisions as globally reusable results.
- Include all semantic inputs in cache keys: schema version, model/engine version, configuration version, canonical position and relevant history, rating context, and evaluation parameters where applicable. Hash canonical serialized inputs; do not use raw credentials or personal identifiers in keys.
- Example namespace: neurochess:v1:<environment>:<kind>:<version>:<digest>. Separate environments and security scopes. Never rely on Redis logical databases as a security boundary.
- Initial configurable TTLs: immutable derived metadata 1 hour; deterministic analysis artifacts 5 minutes; negative lookups 10 seconds only where safe. Add TTL jitter. These are starting policies, not measured optimums.
- Enforce size limits and maxmemory. Use an eviction policy appropriate for disposable cache data (e.g. allkeys-lfu); isolate coordination/rate-limit data in a separate instance if eviction would violate correctness or security.
- Use per-key single-flight locally and bounded distributed coordination only where justified. Avoid stampedes and unbounded waiting. Distributed locks require unique owner tokens, atomic compare-and-delete, expiration and fencing where correctness depends on ownership. Never use Redis locks as a substitute for database constraints.
- Invalidate after successful durable commit. Prefer versioned keys and transactional outbox events for cross-instance invalidation when needed. Never assume Pub/Sub delivery is durable.
- Redis operations require short configurable timeouts, bounded connection pools and circuit breaking. Cache failures degrade to bounded local computation or source-of-truth reads; do not create a retry storm. Security-sensitive rate limits must have an explicit fail-closed or conservative local fallback policy.
- Never run KEYS, FLUSHALL, FLUSHDB or unbounded Lua scripts in production. Use bounded SCAN for maintenance. Use atomic commands/scripts for counters with expiration.
- Redis must not be publicly exposed. Use ACLs, credentials and TLS across untrusted networks. Do not store plaintext secrets or authentication tokens unnecessarily.
- Measure hit/miss rate, evictions, memory, latency, errors, stampede suppression and fallback rate. Do not use high-cardinality cache keys as metric labels.
7. Persistence and data integrity
- PostgreSQL is the source of truth for users, configuration, profile versions, jobs and audit metadata. Redis is not durable authoritative storage.
- Use SQLx or an approved equivalent with parameterized queries, explicit transactions, database constraints, indexes and bounded connection pools.
- Version migrations; test clean installation and upgrades. Prefer expand/contract migrations; require backup and explicit approval for destructive changes.
- Use optimistic concurrency/version fields for configuration updates; idempotency keys for retryable mutations and jobs.
- ClickHouse is for analytical workloads. Use batch inserts, bounded queries and documented partition/order keys. Do not assume transactional equivalence to PostgreSQL.
- Dataset ingestion must stream compressed PGN, enforce input and decompression limits, validate records, deduplicate, checkpoint and resume. Store provenance, checksums, dataset version, parser version and classification version.
- Separate training, calibration and held-out evaluation datasets to avoid leakage. Document filters, rating pools, time controls and sample sizes.
- Keep large datasets and weights out of Git. Use persistent volumes or approved artifact storage with checksums and retention policies.
8. API contracts
- Version public endpoints under /api/v1. Generate OpenAPI from actual DTOs and validate contract compatibility in CI.
- Use strict request schemas, bounded body sizes, explicit units and typed errors. Reject invalid or unsupported positions/configurations before expensive work.
- Return stable error codes, request IDs and safe messages; never expose stack traces, SQL, internal paths or secrets.
- Use HTTP status codes consistently: 400/422 validation, 401 authentication, 403 authorization, 409 conflict, 429 admission/rate limit, 503 unavailable, 504 deadline exceeded as appropriate.
- Bound WebSocket message size, connections, idle time and outbound buffers. Authenticate and authorize each relevant operation. Reject unauthorized origins.
- Define idempotency and retry semantics. Retry only transient, safe operations with exponential backoff, jitter and a total deadline.
- Expose /health for liveness and /ready for readiness; readiness must reflect required model/engine availability without running expensive searches.
9. Performance and reliability
- Initial SLO: end-to-end P95 < 1000 ms, backend P95 < 800 ms under a documented workload. These are targets, not guarantees. Define concurrency, hardware, network, model and engine versions for every benchmark.
- Use bounded queues, semaphores, backpressure and admission control. Reject excess load rather than allowing unlimited latency or memory growth.
- Carry a single request deadline through all layers; reserve time for serialization and cleanup. Avoid nested independent timeouts that exceed the overall budget.
- Separate cold start, warm inference, queue wait and network latency. Measure P50/P95/P99, throughput, timeout rate, CPU, RSS and worker saturation.
- Profile before optimizing; avoid premature SIMD, unsafe code or custom allocators. Benchmark release builds with representative workloads and fixed seeds where applicable.
- Graceful shutdown: stop admission, drain bounded in-flight work, cancel remaining tasks, terminate child processes and flush telemetry within a deadline.
- Do not trade legal-move correctness or authorization for speed. No synchronous analytical queries or unnecessary network round trips on the inference hot path.
10. Security baseline
- Threat-model API abuse, malicious PGN/FEN, model supply chain, resource exhaustion, credential theft, unauthorized configuration changes and extension permissions.
- Default to localhost bindings for development and deny-by-default network access. Only the intended reverse proxy/API entry point is public in production. Use TLS and trusted proxy configuration.
- Authenticate users and enforce server-side authorization on every protected operation. Separate viewer, operator and administrator privileges. Never trust client-provided roles or resource ownership.
- Prefer established authentication libraries/providers. If passwords are stored, use Argon2id with reviewed parameters. Use short-lived sessions/tokens, rotation/revocation, secure cookies where appropriate and CSRF protection for cookie-authenticated mutations.
- Restrict CORS to explicit origins; never combine wildcard origins with credentials. Apply CSP and security headers to dashboard. Validate WebSocket origins independently.
- Rate-limit by authenticated identity and trusted client IP; bound expensive endpoints separately. Do not trust arbitrary forwarded headers.
- Use parameterized SQL, validated paths, fixed executable paths and argument arrays. Never interpolate user input into shell commands or unrestricted UCI commands. Prevent SSRF with approved destinations and network policy.
- Treat imported games, model files, URLs and external content as untrusted. Do not execute arbitrary serialized objects or remote code. Verify artifact hashes and approved origins.
- Keep secrets out of Git, Docker images, frontend bundles, URLs, logs and telemetry. Use secret injection; .env.example contains placeholders only. Rotate exposed credentials.
- Use least-privilege service accounts, non-root containers, restricted filesystem permissions and separate database roles. No privileged containers or Docker socket mounts by default.
- Log security-relevant changes with actor, action, timestamp and request ID; redact credentials and sensitive payloads. Define retention and access controls.
- Scan dependencies and images; review licenses (including Stockfish, Maia code/weights and Rust libraries). Do not assume private repository status removes redistribution obligations.
11. Docker and infrastructure
- Use Docker Compose for local deployment. Services: API, dashboard, PostgreSQL, Redis; optional profiles for ClickHouse, offline worker and monitoring.
- Use multi-stage builds, pinned base image versions/digests, reproducible dependency installation and minimal runtime images. Validate CPU architecture and ONNX/Stockfish compatibility (amd64/arm64 as applicable).
- Run as non-root where supported; drop unnecessary capabilities, use no-new-privileges and read-only filesystems where practical. Mount only required writable volumes.
- Use internal networks for databases; do not publish database ports by default. Persist data and model artifacts in named volumes with documented backup/restore procedures.
- Configure health checks, resource limits, restart policy and graceful stop periods. Verify actual limits on the target Compose runtime.
- Do not download large models or datasets on every startup. Use explicit preparation jobs with checksum validation and readiness gating.
- Keep dev/prod configuration separate. Never use default production credentials. Validate required configuration at startup and fail with actionable errors.
12. Dashboard and extension
- React + TypeScript strict mode, reusable shadcn components and shared design tokens. Keep API clients typed and generated/validated against OpenAPI.
- Separate server state from UI state. Handle loading, empty, error, offline and permission-denied states. No fabricated live metrics or silent fallback to demo data.
- Validate configuration on client and server; show units, ranges, version, save status and conflicts. Provide accessible keyboard navigation and responsive layouts.
- Manifest V3 extension: minimum permissions, explicit host allowlist, bundled executable code, strict message validation, no remote scripts, no credential harvesting. Do not inject into competitive game pages or automate third-party play.
- Keep secrets server-side. Do not embed API keys in the extension or dashboard. Treat all client messages as untrusted.
13. Observability
- Use structured tracing with request IDs across API, worker and engine adapters. Redact sensitive fields.
- Prometheus metrics: request duration, status, queue depth, pool utilization, model latency, cache behavior, timeouts, fallback count, dataset job progress and resource usage.
- Avoid unbounded labels (user IDs, FEN, request IDs). Use histograms with useful latency buckets and separate offline from online workloads.
- Provide Grafana dashboards and actionable alerts for saturation, errors, readiness and SLO violations. Protect monitoring endpoints.
14. Testing and CI
- Unit tests for domain invariants, configuration, cache key/version semantics and deadline logic.
- Perft/legal move tests, malformed input tests, UCI fake-process tests, cancellation and worker recovery tests.
- Model export parity tests and legal move mapping tests. Use reproducible fixtures and document tolerances.
- Integration tests with real PostgreSQL/Redis containers: cache hit/miss, expiry, outage, invalidation, concurrency and authorization. Test stale-result isolation and bounded resource use.
- Dataset integrity and held-out statistical tests; distinguish measured results from targets. Benchmark representative hardware and concurrency.
- Frontend type checks, lint, unit tests and critical UI flows. Extension permission and message validation tests.
- CI must run applicable checks and block merges on failures. Use least-privilege GitHub Actions permissions, pinned actions and no secrets in untrusted PR workflows.
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --locked
cargo build --workspace --release --locked
docker compose config --quiet
Run dependency/security scans (e.g. cargo audit, cargo deny and image scanning) when configured. Run frontend checks using the committed package manager lockfile and repository scripts. Do not invent scripts that do not exist.
15. Definition of done
A change is complete only when applicable acceptance criteria are met, architecture boundaries preserved, tests and checks executed or explicitly reported as blocked, security and failure paths reviewed, configuration/migrations documented, and README/OpenAPI/ADRs updated when affected. Report actual results, assumptions and unresolved issues. Never label an unverified feature production-ready.
16. Initial implementation priorities
1. Workspace, configuration, Docker networking, CI and health endpoints.
2. Chess domain and validated Stockfish adapter with bounded pool.
3. Maia export and inference parity spike; verify target hardware before committing to runtime assumptions.
4. Persistence, versioned profiles, cache abstraction and Redis failure tests.
5. Offline dataset pipeline and statistically validated training profiles.
6. Dashboard and independent training environment; authorized analysis extension.
7. Load testing, security review, backup/restore and release readiness.
All proposed technologies, TTLs and performance targets must be validated against actual repository state and deployment constraints. Do not silently treat this planned architecture as implemented.