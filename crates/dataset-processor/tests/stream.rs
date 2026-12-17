use chess_core::{Mainline, Reader};
use std::io::Cursor;
#[test]
fn compressed_records_do_not_leak_illegal_moves() -> std::io::Result<()> {
    let raw = b"[Result \"1-0\"]\n\n1. e5 1-0\n\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n";
    let packed = zstd::encode_all(Cursor::new(raw), 1)?;
    let mut reader = Reader::new(zstd::Decoder::new(Cursor::new(packed))?);
    assert!(matches!(reader.read_game(&mut Mainline)?, Some(Err(_))));
    let game = reader.read_game(&mut Mainline)?.and_then(Result::ok);
    assert_eq!(game.map(|g| g.score()), Some("0-1"));
    assert!(reader.read_game(&mut Mainline)?.is_none());
    Ok(())
}
