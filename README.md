# NeuroChess

NeuroChess is a local chess training and research app. Play a timed game against a rating-conditioned Maia 2 opponent, review a completed PGN with Stockfish, or build empirical profiles from the Lichess archive. The optional [React browser extension](apps/extension/README.md) connects Chess.com computer practice and numeric game pages to the same local engines. Press Ctrl to see up to three candidate moves, a position evaluation and human move probabilities.

## Start locally

Use Docker with Linux containers, BuildKit and a recent Compose v2. The tested host used Docker Desktop on Windows with 8 logical CPUs and about 8 GiB available to Docker. Allow additional disk space for Rust compilation, Python wheels, model weights and any archives you select. The first build requires internet access and can take tens of minutes.

Run from the repository root in PowerShell or a POSIX shell.

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose exec neurochess-api cat /keys/admin
```

Open [the dashboard](http://localhost:3000), paste the last command's output into **Access key** and choose **Connect**. Keep the key private. Use `/keys/operator` for ordinary play and research or `/keys/viewer` for read access. Sessions expire after an hour and end on API restart.

| Service | Address |
| --- | --- |
| Dashboard | [localhost:3000](http://localhost:3000) |
| API reference | [localhost:8080/swagger-ui](http://localhost:8080/swagger-ui) · [OpenAPI JSON](http://localhost:8080/openapi.json) · [Readiness](http://localhost:8080/ready) |
| Grafana | [NeuroChess runtime dashboard](http://localhost:3001/d/neurochess) |
| Prometheus | [Local targets](http://localhost:9090/targets) |

Grafana uses the username `admin`. Retrieve its separate password with `docker compose exec grafana cat /keys/grafana`. Its Prometheus data source and dashboard are provisioned automatically. Databases have no published ports.

The single [Compose file](docker-compose.yml) runs eight persistent services. The initializer, migration and model exporter exit successfully after completing their work. Named volumes retain data, model artifacts and generated keys. Use `docker compose stop` to pause the installation. Keep the volumes and their keys together. See [backup and recovery](Docs/architecture/DATABASE.md).

## Try a workflow

1. **Training Board** offers a clock, ratings, seed and playing style. Start as White, then drag a piece or enter a UCI move such as `e2e4`. Rotate the display, claim an eligible draw, resign, or finish the game. Export the PGN or open **Move Analysis**.
2. **Move Analysis** accepts one completed standard game. Inspect engine lines, losses and the independent move labels. [Classification rules](Docs/architecture/ENGINE.md) explain their meaning and limitations.
3. **Datasets** lists published months. For a small run choose January 2013, all speeds, a 100% sample, training and a cap of two games. The cap bounds scoring work. Download size is still the entire compressed month. Follow progress and review statistics under **Processing Jobs**.
4. Save a versioned **Behavior Profile** or **Rating Profile** with a completed training sample. For **Calibration**, create a separate blitz holdout job and choose a rating band present in that job. A two-game trial only tests the workflow. Treat rating estimates as specific to the configured opponent pool.
5. Use **Benchmarks** for engine timing, **System Health** for current measurements and **Engine Configuration** to adjust resource budgets. Configuration saves warm a replacement runtime before activating a new version.

## Configuration and model preparation

Defaults require no local environment file. Set only the desired overrides in your own `.env` using [.env.example](.env.example) as a reference. Existing files are left in place. Custom ports change the addresses above. Rerun the startup command after changes.

The CPU exporter verifies the Rapid checkpoint, generates the ONNX graph and compares five legal policies with PyTorch. The Rust API repeats parity checks against the saved reference. Select `MAIA_MODELS=rapid,blitz` to prepare both variants and select the active one in Engine Configuration. [Model sources, hashes and encoding](Docs/architecture/ENGINE.md) are documented. Archive ingestion always requires an explicit request.

## Architecture and verification

The [system design](Docs/architecture/SYSTEM_DESIGN.md) describes the Rust 2024 workspace, Axum API, separate offline worker, React dashboard and local monitoring. PostgreSQL holds application state. Moka and Redis cache deterministic inference. Parquet and ClickHouse hold historical evaluations.

| Topic | Guide |
| --- | --- |
| Runtime and API | [Engine](Docs/architecture/ENGINE.md) · [API](Docs/architecture/API.md) · [Cache](Docs/architecture/CACHE.md) |
| Operations | [Data pipeline](Docs/architecture/DATA_PIPELINE.md) · [Storage](Docs/architecture/DATABASE.md) · [Security](Docs/architecture/SECURITY.md) |
| Evidence | [Measurements](Docs/architecture/PERFORMANCE.md) · [Implementation checks](Docs/IMPLEMENTATION.md) · [CI workflow](.github/workflows/quality.yml) |

For a running installation on the default ports, use Python 3.11 or later. These checks write local game, review and job records. The restart check additionally publishes a configuration version and interrupts active sessions. Run that check on an isolated installation.

```sh
python tests/smoke.py --ingest
python tests/restart.py
python benchmarks/training.py --moves 50 --concurrency 1
```

For source checks use the pinned Rust toolchain, Node 24 and the committed lockfiles.

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo build --workspace --release --locked
cd apps/dashboard
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

The optional ignored Rust integration tests require a disposable migrated PostgreSQL database, Redis, the prepared model volume, ONNX Runtime and Stockfish. Supply `DATABASE_URL`, `REDIS_URL`, `MODEL_DIR`, `ORT_DYLIB_PATH` and the engine path where required, then run `cargo test --workspace --locked -- --ignored`. See [the HTTP contract](Docs/architecture/API.md) to regenerate dashboard types.

## Troubleshooting

- **Slow first boot** — inspect `docker compose ps -a` and `docker compose logs --tail 80 model-export migrate neurochess-api`. Ensure Docker can reach package mirrors, the CSSLab checkpoint host and registries. A CPU-only machine can log a GPU discovery warning.
- **Access denied** — reopen the dashboard and exchange the appropriate role key. A viewer cannot start games. A stale settings or game version requires a refresh.
- **No archive list** — check connectivity to database.lichess.org. January 2013 has a pinned digest. A failed transfer can be resumed from Processing Jobs. Check free disk before selecting recent months.
- **Empty graphs** — check the Prometheus targets, wait for the ten-second scrape and make a training request. Rate panels require multiple samples.
- **Port conflicts** — change the port variables described in the environment example and rerun Compose. Keep the bindings on loopback.

## Scope and licenses

The tested path uses CPU Rapid and Linux amd64 containers on Windows. The dashboard training board plays White. The extension treats the bottom color as yours. Standard insufficient-material detection has limits for arbitrary locked positions. Experimental behavior settings and small samples do not establish strength equivalence across rating systems. Use this application for independent practice, supported computer opponents and completed games. Live competitive assistance and third-party board automation are outside the scope.

The project license remains undecided. Before redistribution review all dependency and weight terms, including the following.

- [Stockfish](https://github.com/official-stockfish/Stockfish) is GPLv3. The image uses the [Debian 15.1-4 package](https://sources.debian.org/src/stockfish/15.1-4/) with its embedded network. Provide the required corresponding source when distributing binaries.
- [Shakmaty and pgn-reader](https://github.com/niklasf/shakmaty) use GPL-3.0-or-later. Their licenses affect distribution of linked software.
- [Maia 2](https://github.com/CSSLab/maia2) publishes its code under MIT. Check the pretrained artifact terms separately. [ONNX Runtime](https://github.com/microsoft/onnxruntime) uses MIT and [PyTorch](https://github.com/pytorch/pytorch) uses a BSD-style license.
- The [Lichess database](https://database.lichess.org/) and [opening lines](https://github.com/lichess-org/chess-openings/tree/48a8c0e733facfdc9a3723fe882e51ec28014074) are CC0. The opening tables and their dedication are included under `crates/chess-core/openings`.
- Check the separate service terms for [Redis 7.4](https://redis.io/legal/licenses/), [Grafana](https://grafana.com/licensing/), [ClickHouse](https://github.com/ClickHouse/ClickHouse), [PostgreSQL](https://www.postgresql.org/about/licence/) and [Prometheus](https://github.com/prometheus/prometheus).
