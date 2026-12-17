# Engines and independent training

## Chess state

Shakmaty validates standard positions, legal moves, castling rights, en passant and promotions. UCI moves are round-tripped to reject nonstandard castling input. PGN main lines use pgn-reader and SAN is regenerated from legal play. PGN comments and side variations are omitted. The reference book maps positions from the CC0 Lichess opening lines to ECO and English names. The latest named position wins, including transpositions.

A position history preserves side, legal en passant and castling rights for repetitions. The player can claim after three occurrences or 100 half-moves, including by specifying an intended legal move. Fivefold repetition and 150 half-moves terminate automatically. Checkmate takes priority. Insufficient material follows Shakmaty. Arbitrary fortress or blocked-pawn dead positions are outside its detection. Games use a 1,024-ply safety cap. The online review endpoint accepts one completed, legal main line up to 512 plies and 128 KiB. It trusts a supplied completed result when play could have ended by agreement, resignation or timeout.

## Policy and inference

The preparation image installs the [official Maia 2 package](https://github.com/CSSLab/maia2) 0.11.0 from a SHA-256-pinned wheel and CPU PyTorch 2.8.0. The export script downloads the CSSLab checkpoint and checks its SHA-256 before deserialization. It exports only policy logits, batch size one and ONNX opset 17. The source checkpoint, export manifest, reference cases and graph live on the model volume.

| Variant | Source SHA-256 |
| --- | --- |
| rapid | `65aae8465eed5e65df66a24ea7370715579f9e5435098d06fe18bdb1e267e997` |
| blitz | `5090d5d0d49dc29787c08d13febbed5b2da81a18c2ddcd8a90070cd3b43c44b2` |

For Black the position is mirrored vertically and colors are exchanged. The tensor is NCHW with 12 piece planes ordered pawn through king for each side, then side to move, four castling planes and an en passant square. The model uses a bottom bucket below 1100, 100-point bins and a top bucket starting at 2000. Both ratings are encoded. The default rapid model is used even for other clock settings unless changed explicitly. Extreme ratings therefore share neural buckets.

Five reference positions include both sides, castling rights, en passant and promotion. Python checks raw logits with 1e-4 absolute and 1e-5 relative tolerances and identical legal argmax. Rust verifies the graph hash, model kind, input count and policy shape, uses the exported vocabulary, masks illegal moves before softmax and checks every legal probability within 1e-4 plus the same top move. Failure prevents runtime activation. One CPU session runs off the async executor behind a one-permit gate. No GPU path is enabled. The native call can finish after a caller times out, retaining the permit until it returns.

## Stockfish and clocks

Debian Stockfish 15.1-4 is checked against the architecture-specific package hash from [Debian](https://packages.debian.org/bookworm/amd64/stockfish/download). It includes nn-ad9b42354671.nnue. Workers verify the engine identity and network option, negotiate WDL, configure hash and threads, and await readyok. UCI scores are from the side to move. Mate scores use signed 30,000 minus distance for comparison, with the original mate distance retained. Upper and lower bounds remain tagged. Search uses the starting FEN and full legal history.

Each pre-warmed process has exclusive ownership in a Tokio worker. Admission is bounded at two waiting requests per process. Native iterative deepening gets 80% of the remaining budget. A cancelled request sends stop and drains to bestmove. A missed drain deadline or IO failure kills and replaces the process. Timed decisions use the available legal Maia or engine result if one side expires. If neither finishes, the first legal move is explicitly marked as a fallback. Tournament decisions require both engines.

The adaptive target is remaining time divided by 28 plus 75% of increment, bounded by the configured maximum and a 30 ms reserve. PostgreSQL measures elapsed wall time between accepted human turns. Search uses a monotonic timer. Optimistic game versions prevent concurrent double-play. Games have no background clock service. Timeout is adjudicated on the next game read or action.

## Behavior and calibration

Sampling starts from the masked policy. A seed plus ply controls the random draw. Empirical mean loss in the matching 200-point band, time control and phase adjusts temperature. Without that cell, the profile's target mean loss is used. Complexity uses legal move count. Low clock time broadens the policy. Sharp and quiet styles change the weight of captures and checks. A preferred ECO prefix changes opening weights. Measured Stockfish candidate losses downweight evaluated inferior candidates. These are experimental coefficients, not an assurance of any frequency or rating. No game has a mistake quota.

A tournament alternates colors against a separate baseline Maia profile, uses one thread and 1,500 nodes per search with a cleared hash, and requires a held-out blitz sample. It uses a fixed 5-minute decision context, with no simulation of wall-clock forfeits. Games reaching 400 plies without a result invalidate the run. An expected score uses the standard logistic Elo formula. Observed score counts draws as half. The estimate uses half-point smoothing and an inverse Elo transformation. The displayed interval transforms a Wilson-style approximation for fractional scores. A calibration run needs many independent games for meaningful inference. The rating represents the configured simulation pool. No cross-pool mapping to FIDE, Chess.com or other rating pools is implied.

## Classification nc-1

For engine score c in centipawns, the independent win proxy is 1 / (1 + exp(−c / 270)). A best move has zero loss. Other losses are floored at zero. Reported loss is capped at 1,000 cp for aggregation. Accuracy is 100 × exp(−4 × probability loss). Book membership is an independent flag.

Apply the following rules in order.

1. Brilliant requires an engine-best non-capture by a rook or queen exposed to immediate capture, a second-line gap of at least 120 cp and a best score of at least −30 cp.
2. Great requires a best move with a gap of at least 100 cp in a position within 400 cp of equality.
3. Blunder requires a probability drop of at least 20 percentage points, losing an immediate forced-mate line or entering a forced loss by mate.
4. Mistake and Inaccuracy use 10 and 4.5 percentage points, respectively. For absolute best scores below 600 cp, losses of 200 and 90 cp also qualify.
5. Remaining named positions are Book. A tied best score is Best. At most 18 cp or less than one percentage point is Excellent. The rest are Good.

This heuristic does not reproduce a proprietary classification. Tactical labels and mate judgments depend on search quality. Review uses 3,000 nodes, offline scoring uses 1,500. Phase is endgame at 12 or fewer pieces, opening before ply 18 otherwise, then middlegame.
