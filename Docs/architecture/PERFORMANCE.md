# Performance and validation

## Loopback training

Measured on 17 December 2026 on an Intel Core i7-2600 with 16 GB of RAM, Windows and Docker Desktop Linux amd64. Docker exposed 8 logical CPUs and about 7.73 GiB. Compose capped the API at 4 CPUs and 1,800 MiB. The separate dataset worker was idle. These measurements cover the final release application with the security updates applied. Raw observations are saved for [one client](../../benchmarks/results/one-client.json) and [two clients](../../benchmarks/results/two-clients.json).

Two pre-warmed Stockfish 15.1 processes each used one thread and 32 MiB hash. Maia 2 Rapid used a single ONNX Runtime 1.23.2 CPU session. Adaptive search had a 450 ms ceiling, with an 80% native soft deadline. The local policy cache had 2,048 entries and a 300-second TTL. No GPU was used.

Run these from the root with an idle installation on the default ports.

```sh
python benchmarks/training.py --moves 50 --concurrency 1
python benchmarks/training.py --moves 25 --concurrency 2
```

| Concurrent games | Replies | HTTP P50 | HTTP P95 | HTTP P99 | Decision P95 | Replies/s | Timeouts | Fallbacks |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 50 | 369.14 ms | 394.17 ms | 474.18 ms | 361 ms | 4.02 | 0 | 0 |
| 2 | 50 | 371.04 ms | 387.23 ms | 395.23 ms | 363 ms | 5.34 | 0 | 0 |

Each client created a separate 5+3 game, with both ratings set to 1500 and a Balanced profile. The client played e4 first, then chose legal moves deterministically. Each measured request sent the move through the dashboard proxy, checked authorization, validated game state, obtained a reply, persisted it and read the complete JSON response. A terminal human move without a reply is excluded. Wall time for throughput includes creating and resigning games. Percentiles use nearest ranks. Browser layout, network transit beyond the host and human think time are excluded.

The first run saw one L1 hit. The second reused 18 L1 policies, including positions already encountered in the first run. The two-client result cannot be interpreted as a speedup per client. API RSS at the final samples was 193,978,368 and 194,183,168 bytes respectively, excluding child engines. The 1,000 ms HTTP P95 target was met in these two small runs. The sample does not establish a general SLA, tail behavior under saturation or a cross-machine comparison.

Cold process initialization with existing artifacts took 1,907 ms at Compose startup and 1,781 ms on an API restart. This timer excludes image builds, model preparation and Compose health polling. A separate dashboard benchmark ran 12 warm decisions with P50/P95/P99 of 361/362/362 ms. The dashboard request percentiles cover mixed traffic. Use the script above for move round trips.

## Real integration evidence

| Check | Observation |
| --- | --- |
| Standard chess | Starting-position perft depth 4 yielded 197,281. Tests cover illegal moves, mate, stalemate, promotion, castling, en passant and draw history. |
| Rapid parity | All five top moves matched. Maximum absolute PyTorch to ONNX logit difference was 1.43e-5. Rust masked probability difference was 6.26e-7. |
| Model identity | The verified 84,400,488-byte Rapid graph had SHA-256 `fbf54b6061fea8eab3549b6f66fb20c10c89a4715a7172acd4e9ec7fab7e08e0`. |
| January 2013 | Two training games with 56 plies, two holdout games with 74 plies and a separate three-game blitz holdout with 197 plies. Release smoke tests repeated the two smaller jobs. Job counters include reprocessing. |
| February 2013 | A new transfer with pause and resume fetched 18,151,480 bytes. SHA-256 was `c136acdf343293c45252906fee91e3b561fb26a936979f52dbe04bb649a2fd86`. One sampled game produced 43 evaluated plies. |
| Calibration | Two alternating-color study games at 1650 against 1500, seed 42, yielded one draw and one loss. The study compared 76 simulated and 99 held-out blitz moves in the 1600–1799 band. An approximate interval of 875–1743 is too wide for a strength claim. |
| Persistence | A fresh PostgreSQL instance and a repeated migration both passed the real store test. After an API restart the saved configuration version remained, the old bearer session expired and a shared Redis policy was reused. |
| Monitoring | The preconfigured Grafana dashboard and data source loaded, and the Grafana proxy returned positive API resident memory samples from Prometheus. |

Across eight ingestion jobs, PostgreSQL and ClickHouse agreed on 630 scored plies. There were 16 Parquet files. Counting unique game digests and distinct game-ply pairs gave eight games and 370 plies. Repeated smoke tests intentionally processed some of the same games.

The tests create local records. The benchmark script emits configuration, engine identity, CPU and RSS snapshots, cache counters and individual move timings as JSON. Retain the output from each run when comparing changes. Repeat with representative games and more independent samples before raising concurrency or changing default budgets.
