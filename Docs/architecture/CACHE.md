# Cache contract

| Layer | Contents | Lifetime |
| --- | --- | --- |
| L0 | One native Stockfish hash table per engine | Pool lifetime, cleared with ucinewgame for node-limited studies |
| L1 | Moka future cache of legal Maia policies | Configured entry count and TTL. Defaults are 2,048 and 300 seconds |
| L2 | Redis policy JSON, monthly index, mutation counters | Policy TTL plus up to 10% jitter, one-hour catalog, one-minute counters |

The policy key includes the schema, deployment scope and engine configuration version plus SHA-256 of model hash, canonical FEN and both ratings. The graph sees these position features only. Search histories, clock states, seeded draws and final actions are excluded from shared caching. Profiles and openings are immutable snapshots. A successful configuration change replaces the entire runtime and its local cache. Old shared entries expire under their old version.

Moka coalesces equal policy requests. Only a miss attempts the short Redis read. A failed or slow read can fall back to local inference. Values are checked against the legal position. Connection attempts are bounded and the circuit opens for five seconds on errors. A local admission counter remains active when Redis is unavailable. Redis runs privately with a 96 MiB allkeys-lfu ceiling. Job ownership uses a PostgreSQL session advisory lock. No job correctness depends on Redis eviction behavior.

Status reports local hits and misses and Redis policy hits. Total lookups are local hits plus local misses. No FEN, access key, job ID or account is a metric label.
