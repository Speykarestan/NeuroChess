#![cfg(unix)]
use chess_core::Game;
use std::{fs, os::unix::fs::PermissionsExt, sync::atomic::Ordering, time::Duration};
use stockfish_pool::{Failure, Options, Pool};
use tokio::time::{Instant, sleep};

// A protocol fixture only. The separate ignored integration test requires the real binary.
#[tokio::test]
async fn dead_worker_is_replaced_and_cancelled_output_is_drained()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = std::env::temp_dir().join(format!("neuro-uci-{}", std::process::id()));
    fs::create_dir(&dir)?;
    let path = dir.join("fixture.sh");
    fs::write(
        &path,
        r#"#!/bin/sh
slow=no
while read -r line; do
 case "$line" in
  uci) echo "id name Stockfish 15.1"; echo "option name EvalFile type string default nn-ad9b42354671.nnue";echo uciok;;
  isready) echo readyok;;
  position*e2e4) exit 2;;
  position*d2d4) slow=yes;;
  position*) slow=no;;
  go*) if [ "$slow" = no ]; then echo "bestmove e2e4"; fi;;
  stop) echo "bestmove d7d5";;
  quit) exit 0;;
 esac
done
"#,
    )?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
    let pool = Pool::new(Options {
        path: path.to_string_lossy().to_string(),
        workers: 1,
        threads: 1,
        hash_mb: 4,
    })
    .await?;
    let soon = || Instant::now() + Duration::from_secs(3);
    let mut g = Game::default();
    g.play("e2e4")?;
    assert!(pool.search(&g, soon(), 1, None, None).await.is_err());
    let fresh = Game::default();
    assert_eq!(
        pool.search(&fresh, soon(), 1, None, None).await?.best,
        "e2e4"
    );
    assert_eq!(pool.stats.failures.load(Ordering::Relaxed), 1);
    let mut slow = Game::default();
    slow.play("d2d4")?;
    let task = |p: Pool, g: Game| {
        tokio::spawn(async move {
            p.search(&g, Instant::now() + Duration::from_secs(2), 1, None, None)
                .await
        })
    };
    let first = task(pool.clone(), slow.clone());
    for _ in 0..100 {
        if pool.stats.active.load(Ordering::Relaxed) == 1 {
            break;
        }
        sleep(Duration::from_millis(5)).await
    }
    let second = task(pool.clone(), slow.clone());
    let third = task(pool.clone(), slow);
    for _ in 0..100 {
        if pool.queued() == 2 {
            break;
        }
        sleep(Duration::from_millis(5)).await
    }
    assert!(matches!(
        pool.search(&fresh, soon(), 1, None, None).await,
        Err(Failure::Busy)
    ));
    second.abort();
    third.abort();
    first.abort();
    sleep(Duration::from_millis(80)).await;
    assert_eq!(
        pool.search(&fresh, soon(), 1, None, None).await?.best,
        "e2e4"
    );
    drop(pool);
    fs::remove_file(path)?;
    fs::remove_dir(dir)?;
    Ok(())
}
