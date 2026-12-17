# Storage and recovery

PostgreSQL is authoritative. SQLx applies ordered files from `migrations/` with its migration lock and checksums. The dedicated Compose migration runs with schema-owner access. The API role can read and insert reports and snapshots, update games and jobs, and insert audit records. The worker reads and updates jobs and appends ingestion receipts. Neither long-running service receives the PostgreSQL owner password. A local development process applies migrations itself unless explicitly marked migrated.

| Table | Key and consistency |
| --- | --- |
| snapshots | Composite kind, name and version. Append by comparing the current maximum version in the insert. |
| games | UUID, role and optimistic version. A single conditional update saves the game, move history, PGN and clocks together. |
| reports | UUID and indexed kind, owner and creation time. Contains analysis, benchmark or tournament evidence. |
| jobs | UUID idempotency key and constrained state. Persists filters, provenance, counters, checkpoint, failure and summary. |
| ingested | Unique job and game digest. Receipt and PostgreSQL progress advance in one transaction. |
| audit | Mutation request ID, role, action and timestamp. |

The ClickHouse evaluations table uses ReplacingMergeTree ordered by job, game and ply. Aggregation uses FINAL to collapse replayed rows. A single game is the write batch and Parquet file boundary. Analytical writes precede the PostgreSQL receipt. Restart can replace a file or replay an insert. Cancelled jobs may leave partial analytical rows. Only completed job summaries qualify for profiles or calibration.

## Backup and restore

Pause submissions and stop the worker and API for a consistent multi-store snapshot. Back up the Compose volumes for keys, models, datasets, PostgreSQL and ClickHouse with the stores stopped. Preserve file ownership and encrypt the keys backup separately. The Redis cache can be rebuilt. Grafana provisioning is version controlled, while custom dashboards live in its data volume.

For a logical application backup, use `docker compose exec -T postgres pg_dump -U neuro -Fc -d neuro -f /tmp/neuro.dump` and `docker compose cp postgres:/tmp/neuro.dump ./neuro.dump`. Keep backups outside Git. To restore, use an empty isolated installation, restore the matching keys and volume snapshots, then start Compose. For a database-only recovery use pg_restore into an empty database with the same roles and matching analytical files. Check migration versions, game counts, sample receipt counts and engine readiness before switching clients. Never restore over the only copy of a live volume.
