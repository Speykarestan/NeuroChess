# Delivery checklist

The original scope covered independent training and completed-game review. Checks below describe local evidence on 17 December 2026. The subsequent [computer practice extension](../apps/extension/README.md) has its own build and verification instructions. [ADR 0002](architecture/adr/0002-bot-practice-extension.md) records its scope.

- [x] Inspect main, architecture instructions, remote, resources and installed dependencies.
- [x] Build the locked Rust 2024 workspace in release mode. Validate the single Compose project, all eight service health checks and the three successful one-shot services.
- [x] Apply migrations to a fresh PostgreSQL instance and run them again. Check least-privilege app roles, optimistic versioning, stale updates and persistence across an API restart.
- [x] Exercise legal play, notation, perft and draw rules. See [engine details](architecture/ENGINE.md).
- [x] Exercise Stockfish 15.1, bounded admission, UCI cancellation, response draining and process replacement.
- [x] Check the official Rapid checkpoint and compare PyTorch, ONNX and Rust on five reference positions.
- [x] Ingest checked January and February 2013 Lichess samples. Verify job summaries, distinct ClickHouse game and move counts, and Parquet output.
- [x] Exercise behavior and rating versions, completed PGN analysis, held-out calibration and timing. See [results and limitations](architecture/PERFORMANCE.md).
- [x] Run 14 regular Rust tests, three external integration tests, rustfmt and warning-denying Clippy. Regenerate the API types and confirm there is no drift.
- [x] Check frontend types, lint, three unit tests and the release build. Run Chrome through sign-in, training, review, desktop navigation and a mobile viewport.
- [x] Verify local and shared policy cache hits, interruption and recovery with Redis stopped, and real samples through Grafana and Prometheus.
- [x] Review dependency and application image scans, Git history, local keys, ignored assets, source changes and the target remote. See [scan coverage](architecture/SECURITY.md).

## Reproduce

Use the [startup and test instructions](../README.md) with the default ports. `python tests/smoke.py --ingest` writes two real jobs. `python tests/restart.py --outage` interrupts the local API and Redis, so use an isolated installation. [CI](../.github/workflows/quality.yml) runs checks on pushes and pull requests without deployment.

CPU Rapid on Linux amd64 is the validated configuration. Blitz, GPU execution, native ARM and large archive campaigns were outside the measured runs. No rating validity is inferred from the small held-out sample.
