use super::*;
use crate::crypto::b64;
use crate::crypto::tests::seal_frame;

/// `pcm` as E2EE Opus frames of 20 ms, as a browser sends them.
pub fn encrypted(secret: &str, pcm: &[i16]) -> Vec<Frame> {
    let mut encoder =
        opus::Encoder::new(RATE as u32, opus::Channels::Mono, opus::Application::Voip).unwrap();
    encoder.set_inband_fec(true).unwrap();
    encoder.set_packet_loss_perc(20).unwrap();
    let seal = seal_frame(secret);
    pcm.as_chunks::<{ RATE / 50 }>()
        .0
        .iter()
        .enumerate()
        .map(|(i, chunk)| Frame {
            seq: 65_500u16.wrapping_add(i as u16),
            ts: (u32::MAX - 9_600).wrapping_add(i as u32 * 960),
            payload: b64(&seal(&encoder.encode_vec(chunk, 400).unwrap())),
        })
        .collect()
}

fn tone(seconds: f32) -> Vec<i16> {
    (0..(RATE as f32 * seconds) as usize)
        .map(|i| ((i as f32 * 440.0 * std::f32::consts::TAU / RATE as f32).sin() * 8000.0) as i16)
        .collect()
}

fn loudness(pcm: &[i16]) -> f64 {
    (pcm.iter().map(|&s| (s as f64).powi(2)).sum::<f64>() / pcm.len() as f64).sqrt()
}

#[test]
fn every_sample_is_at_its_timestamp_across_a_wrap() {
    let frames = encrypted("k", &tone(1.0));
    let audio = decode(&CallKey::new("k"), &frames).unwrap();
    assert_eq!(
        (audio.len(), audio[0].start, audio[0].pcm.len()),
        (1, frames[0].ts, RATE)
    );
    // 0.2 s in is just past the timestamp wrap.
    let range = Range {
        start: shift(frames[0].ts, 3_200),
        end: shift(frames[0].ts, 8_000),
    };
    assert!(range.end < range.start || range.start < frames[0].ts);
    assert_eq!(cut(&audio, &range), audio[0].pcm[3_200..8_000]);
    // A range past the audio is cut to it.
    let past = Range {
        start: shift(frames[0].ts, 15_000),
        end: shift(frames[0].ts, 99_000),
    };
    assert_eq!(cut(&audio, &past).len(), 1_000);
    assert_eq!(wav(&audio[0].pcm).len(), 44 + 2 * RATE);
}

#[test]
fn lost_packets_are_concealed_and_keep_the_timeline() {
    let mut frames = encrypted("k", &tone(1.0));
    frames.drain(20..22);
    frames[30].payload = b64(&[0; 60]); // does not authenticate: as good as lost
    let audio = decode(&CallKey::new("k"), &frames).unwrap();
    assert_eq!((audio.len(), audio[0].pcm.len()), (1, RATE));
    // Not a hole: the concealed 40 ms still carry the tone.
    assert!(loudness(&audio[0].pcm[20 * 320..22 * 320]) > 1_000.0);
}

#[test]
fn a_pause_is_silence_and_a_long_one_a_new_stretch() {
    let mut frames = encrypted("k", &tone(0.6));
    for (i, f) in frames.iter_mut().enumerate() {
        let pause = [0, 24_000, 24_000 + 96_000][i / 10]; // 0.5 s, then 2 s more
        f.ts = f.ts.wrapping_add(pause);
    }
    let audio = decode(&CallKey::new("k"), &frames).unwrap();
    assert_eq!(
        audio.iter().map(|s| s.pcm.len()).collect::<Vec<_>>(),
        [14_400, 3_200]
    );
    assert!(audio[0].pcm[3_200..11_200].iter().all(|&s| s == 0));
    assert_eq!(audio[1].start, frames[20].ts);
}

#[test]
fn another_calls_frames_yield_nothing() {
    let frames = encrypted("k", &tone(0.1));
    assert!(decode(&CallKey::new("other"), &frames).unwrap().is_empty());
}
