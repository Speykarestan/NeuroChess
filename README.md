NeuroChess
A high-performance, Rust-powered chess simulation engine with rating-conditioned human behavior modeling.




Overview
NeuroChess is a chess simulation platform designed to reproduce realistic human decision-making across different rating levels, playing styles, time controls, and game phases. It combines Maia 2 neural move prediction, Stockfish position evaluation, and statistical profiles derived from real human games.

The platform targets sub-second response times and provides an independent Rust backend, web management dashboard, and browser extension for authorized training and analysis environments.
Project status: Early development. The architecture, features, commands, and performance targets below describe the planned system, not verified implementation results.

Core Features
- Rating-conditioned human opponent simulation using Maia 2.
- Configurable ELO, playing style, and statistical move-quality profiles.
- Context-aware inaccuracies, mistakes, and blunders.
- Opening, middlegame, and endgame behavior modeling.
- Historical game ingestion and statistical calibration.
- Stockfish evaluation through reusable UCI engine pools.
- Adaptive search depth and computational budgets for timed practice.
- Independent dashboard and browser extension.
- Docker-based deployment and reproducible benchmarks.
Architecture
```mermaid
flowchart TD
    UI[Web Dashboard] --> API[Rust API - Axum and Tokio]
    EXT[Training Extension] --> API
    API --> ORCH[Engine Orchestrator]
    ORCH --> MAIA[Maia 2 - ONNX Runtime]
    ORCH --> SF[Stockfish UCI Pool]
    ORCH --> BE[Human Behavior Engine]
    ORCH --> TM[Time Manager]
    BE --> PROFILES[Versioned Rating Profiles]
    DATA[Lichess PGN Dataset] --> WORKER[Offline Dataset Processor]
    WORKER --> CLASS[Move Classification and Statistics]
    CLASS --> PROFILES
    WORKER --> PARQUET[Parquet and ClickHouse]
    API --> DB[PostgreSQL and Redis]
```
The initial architecture is a modular monolith with an isolated offline data-processing worker. Latency-sensitive inference must not depend on synchronous analytical database queries.
Technology Stack
Component	Technology
Backend	Rust, Edition 2024
API	Axum, Tokio, REST, OpenAPI
Chess rules	Shakmaty
Human prediction	Maia 2
Neural inference	ONNX Runtime, ort
Position evaluation	Stockfish, UCI
Parallel processing	Rayon
Dataset processing	pgn-reader, zstd, Polars
Dataset storage	PGN, Parquet
Database	PostgreSQL
Analytics	ClickHouse
Cache	Redis / in-memory cache
Dashboard	React, TypeScript, Vite
Design system	Tailwind CSS, shadcn/ui
Extension	WXT, Manifest V3
Observability	Prometheus, Grafana
Deployment	Docker Compose
CI/CD	GitHub Actions
Human Behavior Modeling
Behavior profiles are derived from historical human games and conditioned on player rating, opponent rating, time control, game phase, and position complexity.

Each profile may contain move-quality distributions, average centipawn loss, accuracy, opening preferences, tactical tendencies, and win/draw/loss distributions.
Move Classification
Classification	Description
Brilliant	Exceptional tactical or positional move
Great	Critical or highly impactful move
Best	Highest-evaluated move
Excellent	Near-optimal move
Good	Reasonable move with limited evaluation loss
Book	Recognized opening theory
Inaccuracy	Minor evaluation loss
Mistake	Significant evaluation loss
Blunder	Critical evaluation loss
Classification combines centipawn loss, win probability loss, tactical analysis, and positional context. Book status is tracked separately from move quality. Classification rules are independently defined and do not claim exact parity with proprietary third-party algorithms.

Move-quality distributions are statistical targets across multiple simulated games, not mandatory per-game quotas. Rating and outcome targets must be calibrated against independent evaluation games. Expected Elo score is distinct from win probability because draws contribute half a point.
Neural Inference
Maia 2 is the initial human move prediction model. The planned integration includes ONNX export, Rust inference, model preloading, CPU execution, optional GPU acceleration, version management, and output parity tests against the original PyTorch implementation.

Python is reserved primarily for model preparation, training, and export. ONNX compatibility and numerical parity must be verified before production use.
Chess Evaluation and Time Management
Stockfish provides position evaluation through the UCI protocol. The engine runtime uses pre-warmed workers, bounded concurrency, configurable search budgets, iterative deepening, cancellation, soft and hard deadlines, and legal fallback moves for timed practice environments.

Search depth is adaptive rather than guaranteed within a fixed time budget. Performance is measured on documented hardware under specified concurrency and workload conditions.
Dataset Pipeline
Primary resources:
- Lichess Open Database
- Maia Chess
- Maia 2
- Stockfish
Processing stages:
1. Download and verify compressed PGN files.
2. Stream, validate, and normalize game records.
3. Extract ratings, time controls, and game metadata.
4. Reconstruct legal board positions.
5. Evaluate and classify historical moves.
6. Generate rating-conditioned statistical profiles.
7. Store processed data in Parquet and analytical storage.
8. Validate against independent held-out games.
The pipeline must support bounded memory, parallel processing, checkpointing, resumable jobs, and dataset versioning. Begin with representative samples before scaling to larger datasets. Large datasets and model weights must not be committed directly to Git.
Management Dashboard
Planned modules:
- Engine configuration and health.
- ELO and behavior profile management.
- Move-quality distribution visualization.
- Dataset ingestion and processing status.
- Model management and versioning.
- Interactive training board and completed-game analysis.
- Benchmark results and latency monitoring.
- Configuration import and export.
Browser Extension
A lightweight Manifest V3 client for authorized practice and analysis environments. It connects to the backend API and provides training profile selection, position analysis, configuration synchronization, and connection health monitoring. The extension is not intended for unauthorized assistance during competitive online games.
Repository Structure
NeuroChess/
├── apps/
│   ├── dashboard/
│   └── extension/
├── crates/
│   ├── api/
│   ├── chess-core/
│   ├── engine-orchestrator/
│   ├── maia-runtime/
│   ├── stockfish-pool/
│   ├── behavior-engine/
│   ├── move-classifier/
│   ├── rating-calibration/
│   ├── time-manager/
│   ├── search-controller/
│   ├── opening-book/
│   ├── dataset-processor/
│   └── statistics/
├── tools/model-export/
├── models/
├── datasets/
├── benchmarks/
├── migrations/
├── infrastructure/
├── docs/architecture/
├── tests/
├── .github/workflows/
├── AGENTS.md
├── Cargo.toml
├── Cargo.lock
├── rust-toolchain.toml
├── docker-compose.yml
├── .env.example
├── .gitignore
└── README.md
Getting Started
Prerequisites
- Git
- Docker Engine or Docker Desktop
- Docker Compose v2
- Optional: Rust stable, Node.js LTS, and Python for local development and model preparation.
Installation
The following commands are the intended setup after the initial infrastructure is implemented.
git clone https://github.com/Speykarestan/NeuroChess.git
cd NeuroChess
cp .env.example .env
docker compose up -d --build
Check service status and logs:
docker compose ps
docker compose logs -f
Stop the platform:
docker compose down
Planned Service Endpoints
Service	Address
Dashboard	http://localhost:3000
Engine API	http://localhost:8080
Swagger UI	http://localhost:8080/swagger-ui
Health	http://localhost:8080/health
Readiness	http://localhost:8080/ready
Grafana	http://localhost:3001
Prometheus	http://localhost:9090
Database services remain internal to the Docker network by default. Local development endpoints should bind to loopback unless explicitly configured otherwise.
Local Development
rustup update stable
rustup default stable
rustup component add rustfmt clippy
cargo build --workspace
cargo build --workspace --release
cargo test --workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
Performance Targets
Metric	Initial target
End-to-end P95 latency	< 1,000 ms
Backend P95 latency	< 800 ms
Legal move rate	100% in non-terminal valid positions
Rating calibration error	< 100 rating points
Move distribution error	< 5 percentage points per class
Win-rate calibration error	< 5 percentage points
API availability	99.9%
These are engineering objectives, not measured results. Benchmarks must report hardware, concurrency, model version, dataset version, and cold/warm execution conditions.
Engineering Principles
- Rust-first production runtime and explicit module boundaries.
- Bounded concurrency, memory consumption, and queue sizes.
- No blocking CPU workloads on asynchronous executor threads.
- Preloaded models and reusable engine instances.
- Explicit cancellation, timeout, and graceful shutdown policies.
- Reproducible tests with seeded randomness.
- Versioned model, dataset, and behavior configurations.
- Structured logging and observability.
- No duplicate implementations or unnecessary dependencies.
Testing and Security
Testing includes unit and integration tests, Perft, chess legality, UCI protocol validation, neural inference parity, dataset integrity, statistical calibration, API contracts, concurrency tests, and latency benchmarks.

Security requirements include authentication, strict input validation, rate limiting, resource limits, restricted database access, environment-based secret management, dependency scanning, checksum verification, and non-root containers where supported.
Roadmap
- [ ] Phase 0 — Rust workspace, architecture, Docker, and CI/CD.
- [ ] Phase 1 — Chess core, FEN/PGN support, and Stockfish integration.
- [ ] Phase 2 — Maia 2 ONNX export, inference, and parity validation.
- [ ] Phase 3 — Dataset ingestion, move classification, and statistics.
- [ ] Phase 4 — Human behavior profiles and rating calibration.
- [ ] Phase 5 — Adaptive search, resource management, and benchmarks.
- [ ] Phase 6 — Dashboard, training board, and browser extension.
- [ ] Phase 7 — Security audit, load testing, documentation, and release automation.
Responsible Use
NeuroChess is intended for chess training, human behavior research, rating-based opponent simulation, completed-game analysis, engine benchmarking, and educational applications. Unauthorized engine assistance during competitive online chess games is outside the intended scope.
License
The project license has not yet been selected. Third-party dependencies, datasets, model weights, and engines remain subject to their respective licenses. Review all applicable obligations, including Stockfish's GPL requirements, before redistribution.
NeuroChess — Modeling human decisions, not just optimal moves.