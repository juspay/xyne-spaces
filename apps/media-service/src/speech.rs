//! Where the speech is: the transcription agent's rules over Silero's probabilities, with what
//! must be remembered from one piece of audio to the next.

pub use crate::audio::Range;
use crate::audio::{MAX_GAP, RATE, Stretch, samples_between, shift};
use crate::vad::{CONTEXT, Memory, Silero, WINDOW};
use anyhow::Result;

/// The agent's VAD settings (python-agent config/env.py). One threshold for every profile: what
/// counts as speech does not depend on who listens.
const ACTIVATION: f32 = 0.45;
const DEACTIVATION: f32 = ACTIVATION - 0.15;
/// Speech starts this much before it is noticed.
const PREFIX: usize = RATE / 2;

/// How speech is cut into pieces.
pub struct Profile {
    min_speech: usize,
    min_silence: usize,
    /// Speech without a pause is cut here.
    max_utterance: usize,
}

/// The transcription agent's: short pieces, so each caption is never long in coming. Shorter voiced
/// runs (a breath, a click) are not sent: the recogniser turns them into phantom words.
pub const TRANSCRIBE: Profile = Profile {
    min_speech: RATE * 3 / 10,
    min_silence: RATE * 4 / 10,
    max_utterance: RATE * 30,
};

/// Xyne Colleague's turns (python-agent colleague `COLLEAGUE_TURN_SILENCE_SECONDS`): the whole of
/// what someone says to it, ended by a longer pause; a cough is not a turn.
pub const TURN: Profile = Profile {
    min_speech: RATE * 4 / 10,
    min_silence: RATE * 9 / 10,
    max_utterance: RATE * 60,
};
/// Audio decoded again before the part that matters, for the Opus decoder to settle.
pub const WARM_UP: usize = RATE * 8 / 100;

pub struct State {
    profile: &'static Profile,
    /// Everything before this RTP timestamp has been through the VAD.
    position: u32,
    /// Where the last speech ended: the next one starts no earlier.
    quiet_since: u32,
    speech: Option<Speech>,
    memory: Memory,
}

struct Speech {
    start: u32,
    voiced: usize,
    silence: usize,
}

/// Continues from `state` over `audio`; what it finished is returned in order. `end` finishes the
/// speech in progress too.
pub fn find(
    silero: &mut Silero,
    state: &mut State,
    audio: &[Stretch],
    end: bool,
) -> Result<Vec<Range>> {
    let mut found = Vec::new();
    for stretch in audio {
        if samples_between(state.position, stretch.start) > MAX_GAP as i64 {
            found.extend(state.finish(WINDOW));
            state.position = stretch.start;
            state.quiet_since = stretch.start;
        }
        // From the VAD's context before the position; silence where there is no audio.
        let from = samples_between(stretch.start, state.position) - CONTEXT as i64;
        let sample = |i: i64| usize::try_from(i).map_or(0.0, |i| stretch.pcm[i] as f32 / 32768.0);
        let samples: Vec<f32> = (from..stretch.pcm.len() as i64).map(sample).collect();
        for window in samples.windows(CONTEXT + WINDOW).step_by(WINDOW) {
            let probability = silero.probability(&mut state.memory, window)?;
            found.extend(state.hear(probability));
        }
    }
    if end {
        found.extend(state.finish(WINDOW));
    }
    Ok(found)
}

impl State {
    pub fn with(profile: &'static Profile, ts: u32) -> Self {
        Self {
            profile,
            position: ts,
            quiet_since: ts,
            speech: None,
            memory: Memory::default(),
        }
    }

    /// Everything before this RTP timestamp has been through the VAD.
    pub fn position(&self) -> u32 {
        self.position
    }

    /// Speech is going on now, long enough to be sent: a click or a cough isn't speaking.
    pub fn speaking(&self) -> bool {
        self.speaking_since().is_some()
    }

    /// Where the speech in progress starts, once it is long enough to be sent.
    pub fn speaking_since(&self) -> Option<u32> {
        let speech = self.speech.as_ref()?;
        (speech.voiced >= self.profile.min_speech).then_some(speech.start)
    }

    /// The first packet the next search needs.
    pub fn resume(&self) -> u32 {
        shift(self.position, -(WARM_UP as i64))
    }

    /// The first packet an utterance may still need.
    pub fn keep(&self) -> u32 {
        let start = self
            .speech
            .as_ref()
            .map_or_else(|| self.prefix(), |s| s.start);
        shift(start, -(WARM_UP as i64))
    }

    /// Where speech noticed now would start.
    fn prefix(&self) -> u32 {
        let quiet = samples_between(self.quiet_since, self.position);
        shift(self.position, -quiet.min(PREFIX as i64))
    }

    /// One window's probability; the speech it ends, if it does.
    fn hear(&mut self, probability: f32) -> Option<Range> {
        self.position = shift(self.position, WINDOW as i64);
        let prefix = self.prefix();
        let Some(speech) = &mut self.speech else {
            if probability >= ACTIVATION {
                self.speech = Some(Speech {
                    start: prefix,
                    voiced: WINDOW,
                    silence: 0,
                });
            }
            return None;
        };
        if probability >= ACTIVATION {
            speech.voiced += WINDOW;
            speech.silence = 0;
        } else if probability < DEACTIVATION {
            speech.silence += WINDOW;
        }
        let length = samples_between(speech.start, self.position);
        (speech.silence >= self.profile.min_silence || length >= self.profile.max_utterance as i64)
            .then(|| self.finish(0))
            .flatten()
    }

    /// Ends the speech in progress, if there was enough of it. `tail` takes in samples past the
    /// position, too few for a window, when no more are coming.
    fn finish(&mut self, tail: usize) -> Option<Range> {
        self.quiet_since = self.position;
        let speech = self.speech.take()?;
        (speech.voiced >= self.profile.min_speech).then(|| Range {
            start: speech.start,
            end: shift(self.position, tail as i64),
        })
    }
}

#[cfg(test)]
mod tests;
