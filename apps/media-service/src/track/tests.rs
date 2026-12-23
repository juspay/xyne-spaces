use super::*;
use crate::audio::{RATE, tests::encoded};
use crate::crypto::tests::{opened, seal_frame};

const GATEWAY: [u8; 32] = [7; 32];

/// `pcm` as the agent sends it: E2EE Opus frames of 20 ms.
fn frames(secret: &str, pcm: &[i16]) -> Vec<Frame> {
    let seal = seal_frame(secret);
    let packets = encoded(pcm).into_iter();
    packets
        .map(|p| Frame {
            seq: p.seq,
            ts: p.ts,
            payload: b64(&seal(&p.opus)),
        })
        .collect()
}

/// Streams `frames` in messages of 10 and returns the utterances' starts and lengths in samples. At
/// `lost_at` the connection is lost: a new one gets every frame the answers had not let go of.
fn stream(silero: &mut Silero, frames: &[Frame], mut lost_at: Option<usize>) -> Vec<(u32, usize)> {
    let connect = || Track::new("room", Arc::new(CallKey::new("k")), false);
    let (mut track, mut kept, mut sent, mut said) = (connect(), 0, 0, Vec::new());
    while sent < frames.len() {
        if lost_at.take_if(|at| sent >= *at).is_some() {
            (track, sent) = (connect(), kept);
        }
        let next = (sent + 10).min(frames.len());
        let copy = |f: &Frame| Frame {
            payload: f.payload.clone(),
            ..*f
        };
        let audio = Audio {
            key: None,
            stream: false,
            hints: Some(vec!["Asha".into()]),
            frames: frames[sent..next].iter().map(copy).collect(),
            end: next == frames.len(),
        };
        let heard = track.hear(silero, &GATEWAY, audio).unwrap();
        sent = next;
        kept = frames.partition_point(|f| samples_between(f.ts, heard.keep) > 0);
        said.extend(heard.speech.iter().map(|u| (u.start, length(u))));
    }
    said
}

fn length(u: &Utterance) -> usize {
    let plain = opened(&GATEWAY, &unb64(&u.sealed).unwrap(), b"stt/v1|room");
    let plain: serde_json::Value = serde_json::from_slice(&plain).unwrap();
    assert_eq!(plain["hints"][0], "Asha");
    (unb64(plain["audio"].as_str().unwrap()).unwrap().len() - 44) / 2
}

/// Run with SILERO_MODEL_PATH and SPEECH_PCM (16-bit mono, 16 kHz): `cargo test -- --ignored`.
#[test]
#[ignore]
fn a_lost_connection_changes_nothing() {
    let model = std::env::var("SILERO_MODEL_PATH").unwrap();
    let raw = std::fs::read(std::env::var("SPEECH_PCM").unwrap()).unwrap();
    let pcm: Vec<i16> = raw
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| i16::from_le_bytes(*b))
        .collect();
    let (frames, mut silero) = (frames("k", &pcm), Silero::load(&model).unwrap());
    let whole = stream(&mut silero, &frames, None);
    assert!(!whole.is_empty());
    for lost_at in (10..frames.len()).step_by(70) {
        let again = stream(&mut silero, &frames, Some(lost_at));
        assert_eq!(again.len(), whole.len(), "lost at {lost_at}");
        for (a, b) in again.iter().zip(&whole) {
            assert!(
                samples_between(a.0, b.0).unsigned_abs() as usize <= RATE / 4,
                "{a:?} {b:?}"
            );
            assert!(
                a.1.abs_diff(b.1) <= RATE / 4,
                "lost at {lost_at}: {a:?} {b:?}"
            );
        }
    }
}

/// One second of a tone, as packets on the RTP timeline (which wraps around u32::MAX).
fn tone() -> Vec<Packet> {
    let pcm: Vec<i16> = (0..RATE)
        .map(|i| ((i as f32 / 8.0).sin() * 8000.0) as i16)
        .collect();
    encoded(&pcm)
}

fn opened_chunk(c: &Chunk, aad: &str) -> serde_json::Value {
    serde_json::from_slice(&opened(
        &GATEWAY,
        &unb64(&c.sealed).unwrap(),
        aad.as_bytes(),
    ))
    .unwrap()
}

#[test]
fn chunks_carry_the_speech_in_order_and_seal_their_place_in_it() {
    let mut track = Track::new("room", Arc::new(CallKey::new("k")), true);
    track.hints = vec!["Xyne Spaces".into()];
    track.packets = tone();
    let start = shift(track.packets[0].ts, (WARM_UP + RATE / 10) as i64);
    let (middle, end) = (
        shift(start, (RATE / 4) as i64),
        shift(start, (RATE / 2) as i64),
    );

    let from = track.go_live(start);
    let first = track.chunk(&GATEWAY, from, middle, false).unwrap();
    let last = track.chunk(&GATEWAY, middle, end, true).unwrap();
    assert!(track.live.is_none(), "the stream ends with its last chunk");
    assert_eq!(
        (first.stream == last.stream, first.seq, last.seq),
        (true, 0, 1)
    );
    assert_eq!(
        (first.start, last.start, first.end, last.end),
        (start, start, false, true)
    );

    let id = &first.stream;
    let first = opened_chunk(&first, &format!("stt-stream/v1|room|{id}|0|false"));
    let last = opened_chunk(&last, &format!("stt-stream/v1|room|{id}|1|true"));
    assert_eq!(first["hints"][0], "Xyne Spaces");
    assert!(last.get("hints").is_none(), "hints go once, in chunk 0");
    for (chunk, samples) in [(&first, RATE / 4), (&last, RATE / 4)] {
        assert_eq!(
            unb64(chunk["audio"].as_str().unwrap()).unwrap().len(),
            samples * 2
        );
    }
}

#[test]
fn the_last_chunk_also_carries_the_whole_speech_for_deliver() {
    let mut track = Track::new("room", Arc::new(CallKey::new("k")), true);
    track.hints = vec!["Xyne Spaces".into()];
    track.packets = tone();
    let start = shift(track.packets[0].ts, (WARM_UP + RATE / 10) as i64);
    let (middle, end) = (
        shift(start, (RATE / 4) as i64),
        shift(start, (RATE / 2) as i64),
    );
    let from = track.go_live(start);
    let first = track.chunk(&GATEWAY, from, middle, false).unwrap();
    let last = track.chunk(&GATEWAY, middle, end, true).unwrap();
    assert!(first.fallback.is_none());
    let whole: serde_json::Value = serde_json::from_slice(&opened(
        &GATEWAY,
        &unb64(last.fallback.as_ref().unwrap()).unwrap(),
        b"stt/v1|room",
    ))
    .unwrap();
    assert_eq!(whole["hints"][0], "Xyne Spaces");
    // A WAV of the speech from its start, not only the last chunk.
    assert_eq!(
        unb64(whole["audio"].as_str().unwrap()).unwrap().len(),
        44 + RATE / 2 * 2
    );
}
