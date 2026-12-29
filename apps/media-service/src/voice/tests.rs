use super::*;
use crate::crypto::tests::{open_in, seal_out};

fn voice() -> Voice {
    Voice::new(
        "room-1",
        Arc::new(CallKey::new("k3y")),
        VoiceKey::new("room-1", "s1", &[9; 32]),
    )
    .unwrap()
}

fn pcm_bytes(samples: usize) -> Vec<u8> {
    (0..samples)
        .flat_map(|i| (((i as f32 * 0.05).sin() * 8000.0) as i16).to_le_bytes())
        .collect()
}

/// What a client of the call hears of the frames.
fn heard(frames: &Value) -> usize {
    let key = CallKey::new("k3y");
    let mut decoder = opus::Decoder::new(MING_RATE as u32, opus::Channels::Mono).unwrap();
    let mut out = [0i16; 5760];
    frames["frames"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            decoder
                .decode(
                    &key.open_frame(&unb64(f.as_str().unwrap()).unwrap())
                        .unwrap(),
                    &mut out,
                    false,
                )
                .unwrap()
        })
        .sum()
}

#[test]
fn a_reply_becomes_the_call_s_frames() {
    let mut v = voice();
    let stream = VoiceKey::new("room-1", "s1", &[9; 32]);
    // 250 ms: 12 whole frames, 10 ms over.
    let first = v
        .say(0, &b64(&seal_out(&stream, 0, &pcm_bytes(6000))))
        .unwrap();
    assert_eq!(
        (heard(&first), first["ms"].as_u64()),
        (12 * FRAME, Some(240))
    );
    let rest = v.say_end().unwrap();
    assert_eq!(heard(&rest), FRAME, "the last frame, filled with silence");
    assert_eq!(v.say_end().unwrap()["frames"], json!([]));

    // In order only, and only this stream's.
    assert!(
        v.say(0, &b64(&seal_out(&stream, 0, &pcm_bytes(480))))
            .is_err()
    );
    // Another stream's chunk, numbered far ahead: refused, and it holds back none of this one's.
    assert!(
        v.say(
            50,
            &b64(&seal_out(
                &VoiceKey::new("room-1", "s2", &[9; 32]),
                50,
                &pcm_bytes(480)
            ))
        )
        .is_err()
    );
    // Dropped: what was short of a frame goes too.
    v.say(3, &b64(&seal_out(&stream, 3, &pcm_bytes(100))))
        .unwrap();
    v.drop_reply().unwrap();
    assert_eq!(v.say_end().unwrap()["frames"], json!([]));
}

#[test]
fn a_stream_serves_until_its_key_expires() {
    let v = Voice::new(
        "room-1",
        Arc::new(CallKey::new("k3y")),
        VoiceKey::new("room-1", "s1", &[9; 32]).until(1_000),
    )
    .unwrap();
    assert!(!v.expired(999));
    assert!(v.expired(1_000));
    assert!(
        !voice().expired(u64::MAX - 1),
        "a key with no expiry of its own"
    );
}

#[test]
fn upsampling_keeps_the_signal() {
    assert_eq!(
        upsample(&[0, 300, 600, 900]),
        vec![0, 200, 400, 600, 800, 900]
    );
    assert_eq!(upsample(&vec![7; 16_000]).len(), 24_000);
}

/// Run with SILERO_MODEL_PATH and SPEECH_PCM (16-bit mono, 16 kHz): `cargo test -- --ignored`.
#[test]
#[ignore]
fn a_turn_goes_out_in_sealed_chunks() {
    use crate::audio::tests::encoded;
    use crate::crypto::tests::seal_frame;
    let model = std::env::var("SILERO_MODEL_PATH").unwrap();
    let raw = std::fs::read(std::env::var("SPEECH_PCM").unwrap()).unwrap();
    let pcm: Vec<i16> = raw
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| i16::from_le_bytes(*b))
        .collect();
    let seal = seal_frame("k3y");
    let frames: Vec<Frame> = encoded(&pcm)
        .into_iter()
        .map(|p| Frame {
            seq: p.seq,
            ts: p.ts,
            payload: b64(&seal(&p.opus)),
        })
        .collect();
    let mut silero = Silero::load(&model).unwrap();
    let mut v = voice();
    let stream = VoiceKey::new("room-1", "s1", &[9; 32]);
    let (mut seq, mut spoke) = (0, false);
    for (i, batch) in frames.chunks(10).enumerate() {
        let batch = batch
            .iter()
            .map(|f| Frame {
                payload: f.payload.clone(),
                ..*f
            })
            .collect();
        let heard = v
            .hear(&mut silero, batch, (i + 1) * 10 >= frames.len(), false)
            .unwrap();
        spoke |= heard["speaking"] == true;
        for turn in heard["turns"].as_array().unwrap() {
            for chunk in turn["chunks"].as_array().unwrap() {
                assert_eq!(chunk["seq"], seq);
                assert!(
                    open_in(
                        &stream,
                        seq,
                        &unb64(chunk["data"].as_str().unwrap()).unwrap()
                    )
                    .unwrap()
                    .len()
                        <= CHUNK * 2
                );
                seq += 1;
            }
        }
    }
    assert!(spoke && seq > 0, "the speech was heard and sent");
}
