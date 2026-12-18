use super::*;

/// A call recorded by a keyless receiver (`[u16 sif len][sif]`, then `[u16 seq][u32 ts][u16 len]
/// [frame]` per packet) through the whole path. Run with RECORDED_FRAMES, RECORDED_KEY and
/// SILERO_MODEL_PATH set: `cargo test -- --ignored --nocapture`.
#[test]
#[ignore]
fn recorded_call_becomes_utterances() {
    let data = std::fs::read(std::env::var("RECORDED_FRAMES").unwrap()).unwrap();
    let sif_len = u16::from_be_bytes([data[0], data[1]]) as usize;
    let sif = data[2..2 + sif_len].to_vec();
    let (tx, rx) = std::sync::mpsc::channel();
    let mut at = 2 + sif_len;
    while at + 8 <= data.len() {
        let seq = u16::from_be_bytes([data[at], data[at + 1]]);
        let ts = u32::from_be_bytes(data[at + 2..at + 6].try_into().unwrap());
        let len = u16::from_be_bytes([data[at + 6], data[at + 7]]) as usize;
        tx.send(Input::Frame {
            track: 1,
            seq,
            ts,
            payload: data[at + 8..at + 8 + len].to_vec(),
        })
        .unwrap();
        at += 8 + len;
    }
    drop(tx);
    let (out, mut utterances) = tokio::sync::mpsc::unbounded_channel();
    let cipher = Some(crate::crypto::frame_cipher(
        &std::env::var("RECORDED_KEY").unwrap(),
    ));
    let started = std::time::Instant::now();
    run(
        rx,
        out,
        cipher,
        sif,
        Silero::load(&std::env::var("SILERO_MODEL_PATH").unwrap()).unwrap(),
    );
    let mut total = 0;
    let mut first_at = None;
    while let Ok(u) = utterances.try_recv() {
        let start = *first_at.get_or_insert(u.at);
        println!(
            "utterance at +{:.2}s, {:.2}s long",
            u.at - start,
            u.pcm.len() as f64 / RATE as f64
        );
        total += u.pcm.len();
    }
    println!(
        "{:.2}s of speech in {} ms",
        total as f64 / RATE as f64,
        started.elapsed().as_millis()
    );
    assert!(total > RATE * 10, "most of the recording is speech");
}
