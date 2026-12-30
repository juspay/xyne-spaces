use super::*;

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
    let mut state = State::with(&TRANSCRIBE, 0);
    let second = WINDOWS_PER_SECOND;
    let found = hear(&mut state, &[(0.1, second), (0.9, second), (0.1, second)]);
    let noticed = ((second + 1) * WINDOW) as i64;
    let silent = ((2 * second + TRANSCRIBE.min_silence.div_ceil(WINDOW)) * WINDOW) as i64;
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
    let mut state = State::with(&TRANSCRIBE, 0);
    assert!(hear(&mut state, &[(0.9, 3), (0.1, WINDOWS_PER_SECOND)]).is_empty());
    let found = hear(&mut state, &[(0.9, 65 * WINDOWS_PER_SECOND)]);
    assert_eq!(found.len(), 2);
    let lengths = found.iter().map(|r| samples_between(r.start, r.end));
    assert!(
        lengths
            .into_iter()
            .all(|l| l < (TRANSCRIBE.max_utterance + WINDOW) as i64)
    );
    assert_eq!(found[0].end, found[1].start, "nothing is lost at the cut");
}

#[test]
fn only_speech_long_enough_to_send_is_speaking() {
    // Talking over the colleague stops it: a sound too short to be a turn must not.
    let mut state = State::with(&TURN, 0);
    hear(&mut state, &[(0.1, WINDOWS_PER_SECOND), (0.9, 3)]);
    assert!(!state.speaking());
    hear(&mut state, &[(0.9, WINDOWS_PER_SECOND)]);
    assert!(state.speaking());
}

#[test]
fn what_is_kept_covers_the_speech_in_progress() {
    let mut state = State::with(&TRANSCRIBE, 0);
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
