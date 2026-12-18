use super::*;
use crate::audio::{decode, tests::encrypted};
use crate::crypto::CallKey;

const WINDOWS_PER_SECOND: usize = RATE / WINDOW; // 31

/// Runs probabilities through the rules, one per window.
fn hear(state: &mut State, runs: &[(f32, usize)]) -> Vec<Range> {
    runs.iter()
        .flat_map(|&(p, n)| std::iter::repeat_n(p, n))
        .filter_map(|p| state.hear(p))
        .collect()
}

fn samples(range: &Range) -> (i64, i64) {
    (
        samples_between(0, range.start),
        samples_between(0, range.end),
    )
}

#[test]
fn speech_starts_before_it_is_noticed_and_ends_after_silence() {
    let mut state = State::at(0);
    let second = WINDOWS_PER_SECOND;
    let found = hear(&mut state, &[(0.1, second), (0.9, second), (0.1, second)]);
    let noticed = ((second + 1) * WINDOW) as i64;
    let silent = ((2 * second + MIN_SILENCE.div_ceil(WINDOW)) * WINDOW) as i64;
    assert_eq!(
        found.iter().map(samples).collect::<Vec<_>>(),
        [(noticed - PREFIX as i64, silent)]
    );

    // The next speech does not reach back into the one before it.
    let again = hear(&mut state, &[(0.9, second), (0.1, second)]);
    assert!(samples(&again[0]).0 >= silent);
}

#[test]
fn a_click_is_not_speech_and_a_monologue_is_cut() {
    let mut state = State::at(0);
    assert!(hear(&mut state, &[(0.9, 3), (0.1, WINDOWS_PER_SECOND)]).is_empty());
    let found = hear(&mut state, &[(0.9, 65 * WINDOWS_PER_SECOND)]);
    assert_eq!(found.len(), 2);
    let lengths = found.iter().map(|r| samples_between(r.start, r.end));
    assert!(
        lengths
            .into_iter()
            .all(|l| l < (MAX_UTTERANCE + WINDOW) as i64)
    );
    assert_eq!(found[0].end, found[1].start, "nothing is lost at the cut");
}

#[test]
fn what_is_kept_covers_the_speech_in_progress() {
    let mut state = State::at(0);
    hear(&mut state, &[(0.1, 100)]);
    assert_eq!(
        samples_between(state.keep(), state.position),
        (PREFIX + WARM_UP) as i64
    );
    hear(&mut state, &[(0.9, 100)]);
    let start = state.speech.as_ref().unwrap().start;
    assert_eq!(samples_between(state.keep(), start), WARM_UP as i64);
    assert_eq!(
        samples_between(state.resume(), state.position),
        WARM_UP as i64
    );
}

/// Real speech asked for piece by piece, as the agent does, against all of it at once. Run with
/// SILERO_MODEL_PATH and SPEECH_PCM (16-bit mono, 48 kHz): `cargo test --release -- --ignored`.
#[test]
#[ignore]
fn pieces_give_the_same_speech_as_the_whole() {
    let model = std::env::var("SILERO_MODEL_PATH").unwrap();
    let raw = std::fs::read(std::env::var("SPEECH_PCM").unwrap()).unwrap();
    let pcm: Vec<i16> = raw
        .as_chunks::<6>()
        .0
        .iter()
        .map(|s| i16::from_le_bytes([s[0], s[1]]))
        .collect();
    let (frames, key) = (encrypted("k", &pcm), CallKey::new("k"));
    let mut silero = Silero::load(&model).unwrap();

    let audio = decode(&key, &frames).unwrap();
    let (_, whole) = find(&mut silero, None, &audio, true).unwrap();

    let started = std::time::Instant::now();
    let (mut state, mut pieces, mut resume) = (None, Vec::new(), frames[0].ts);
    for sent in (0..frames.len()).step_by(12).chain([frames.len()]) {
        let first = frames.partition_point(|f| samples_between(resume, f.ts) < 0);
        let audio = decode(&key, &frames[first..sent.max(first)]).unwrap();
        if audio.is_empty() {
            continue;
        }
        let last = sent == frames.len();
        let (next, found) = find(&mut silero, state, &audio, last).unwrap();
        // The state survives the trip through the caller.
        let next = key.open_state(&key.seal_state(&next).unwrap()).unwrap();
        resume = next.resume();
        state = Some(next);
        pieces.extend(found);
    }
    let seconds = pcm.len() as f64 / RATE as f64;
    println!(
        "{} utterances in {seconds:.1}s of audio, {:?} of work",
        pieces.len(),
        started.elapsed()
    );
    assert!(!whole.is_empty());
    assert_eq!(pieces.len(), whole.len());
    for (a, b) in pieces.iter().zip(&whole) {
        let off = samples_between(a.start, b.start)
            .abs()
            .max(samples_between(a.end, b.end).abs());
        assert!(off <= 2 * WINDOW as i64, "{a:?} {b:?}");
    }
}
