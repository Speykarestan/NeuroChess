# Archive processing

The [Lichess standard database](https://database.lichess.org/) is CC0. The dashboard fetches the published [SHA-256 index](https://database.lichess.org/standard/sha256sums.txt) through the API. January 2013 is pinned locally for a bootstrap sample. No archive is requested at Compose startup.

1. In Datasets select a month and a game cap. A cap limits engine evaluations. Download size is the whole compressed month. The smallest example is January 2013 at 17,761,302 bytes.
2. Choose rating bounds for both players, time control, sampling percentage and partition. Queue a separate holdout job for calibration. Choose blitz and a band represented by the resulting data.
3. Processing Jobs shows transferred bytes, selected games and evaluated moves. Pause, resume or cancel there. Pausing takes effect at a transfer or game boundary. Failed jobs can resume. A cancelled job keeps its files.
4. Open statistics on a completed job to inspect counts, percentages, estimated accuracy, average loss, result counts and a Wilson interval for the blunder proportion. Phase, rating and speed filters apply to moves. Result counts cover the full job.
5. Save a behavior or rating profile linked to a completed training job. The game freezes the inputs at creation. Holdout jobs are rejected as training inputs.

## Data flow

The client cannot supply an HTTP address, path, executable or SQL. Only a validated YYYY-MM becomes part of the Lichess archive name. The download uses HTTPS with redirect rejection. A partial archive resumes with Range and the returned offset is validated. An ignored Range restarts the partial file. The worker verifies SHA-256 before opening a file. A bad partial file is quarantined. Remove an invalid cached archive only after inspecting its origin and retaining any required evidence.

The worker processes one job at a time under a PostgreSQL session lock. Zstandard decoding limits the window to 512 MiB and the decompressed stream to 800 GB. The compressed ceiling is 100 GB. The main-line parser checks move legality, limits tag size and game length and streams batches of 32 games. The channel holds two batches. Two Rayon threads perform record selection. A separate single-thread Stockfish process evaluates selected moves. The worker container is CPU and memory limited. Very large monthly archives may require tighter caps or more local resources.

Estimated duration is base seconds plus 40 increments. Bullet is under 180 seconds, blitz under 480, rapid under 1,500, otherwise classical. A deterministic digest of the Site field and UCI sequence selects a disjoint 80% training or 20% holdout population before sampling. The same source game can be intentionally re-evaluated in a new job. Duplicate detection is scoped to the job.

Parquet output uses one file per game at `/datasets/<job>/<digest>.parquet`. A bounded JSONEachRow insertion writes the same moves to ClickHouse. PostgreSQL stores the checksum, filters, split, versions, counters, progress and completed aggregate. Recovery replays from the start of the compressed stream and skips committed ordinals. This can take time on large files. The process does not load a full archive or keep a global in-memory game set.

For a real validation run use `python tests/smoke.py --ingest`. The two jobs verify counts against the stored aggregates. Check the worker logs, then inspect the jobs table and data volume. For a cached sample, copy a verified archive to `/datasets/2013-01.pgn.zst` in the worker volume. It is hashed again before processing.
