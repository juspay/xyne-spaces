use super::*;
use crate::crypto::tests::{opened, opens};
use crate::crypto::unb64;

const GATEWAY_KEY: [u8; 32] = [9; 32];

fn voice() -> Voice {
    Voice::new("room-1", Arc::new(CallKey::new("k3y")), "s1", GATEWAY_KEY)
}

#[test]
fn a_turn_s_chunk_opens_only_at_the_gateway_for_its_call_stream_and_place() {
    let v = voice();
    let sealed = v.seal_in(3, b"pcm");
    assert_eq!(
        opened(&GATEWAY_KEY, &sealed, b"voice-in/v1|room-1|s1|3"),
        b"pcm"
    );
    for aad in [
        "voice-in/v1|room-2|s1|3",
        "voice-in/v1|room-1|s2|3",
        "voice-in/v1|room-1|s1|4",
        "stt/v1|room-1",
    ] {
        assert!(!opens(&GATEWAY_KEY, &sealed, aad.as_bytes()), "{aad}");
    }
    assert!(!opens(&[8; 32], &sealed, b"voice-in/v1|room-1|s1|3"));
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
                let aad = format!("voice-in/v1|room-1|s1|{seq}");
                let sealed = unb64(chunk["data"].as_str().unwrap()).unwrap();
                assert!(opened(&GATEWAY_KEY, &sealed, aad.as_bytes()).len() <= CHUNK * 2);
                seq += 1;
            }
        }
    }
    assert!(spoke && seq > 0, "the speech was heard and sent");
}
