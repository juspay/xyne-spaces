//! A call's audio, on its own thread: each track's encrypted Opus frames are reordered, decrypted,
//! decoded to 16 kHz (concealing lost packets), and cut into utterances by Silero VAD.

use crate::crypto::decrypt_frame;
use crate::vad::{Silero, State, WINDOW};
use aes_gcm::Aes128Gcm;
use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::Receiver;
use tokio::sync::mpsc::UnboundedSender;

const RATE: usize = 16_000;
/// Packets held back for a late one before it counts as lost (~60 ms).
const REORDER: usize = 3;
/// The agent's VAD settings (python-agent config/env.py).
const ACTIVATION: f32 = 0.45;
const DEACTIVATION: f32 = ACTIVATION - 0.15;
const MIN_SPEECH: usize = RATE * 15 / 100;
const MIN_SILENCE: usize = RATE * 4 / 10;
const PREFIX: usize = RATE / 2;
/// Speech without a pause is cut here, so its text is never long in coming.
const MAX_UTTERANCE: usize = RATE * 30;
/// Longest silence filled in for a timestamp jump (DTX); a longer one (mute) restarts the clock.
const MAX_FILL: usize = RATE;

pub enum Input {
    Frame {
        track: u16,
        seq: u16,
        ts: u32,
        payload: Vec<u8>,
    },
    /// End the track's utterance in progress (track gone, or transcription turned off).
    Flush(Option<u16>),
}

pub struct Utterance {
    pub track: u16,
    /// Unix seconds at which the speech started.
    pub at: f64,
    pub pcm: Vec<i16>,
}

struct Speech {
    start: u64,
    pcm: Vec<i16>,
    voiced: usize,
    silence: usize,
}

struct Track {
    decoder: opus::Decoder,
    next: Option<u16>,
    held: HashMap<u16, (u32, Vec<u8>)>,
    /// RTP timestamp and wall clock of sample 0 (Opus RTP runs at 48 kHz).
    origin: Option<(u32, f64)>,
    produced: u64,
    last_len: usize,
    vad: State,
    pending: Vec<f32>,
    prefix: VecDeque<i16>,
    speech: Option<Speech>,
}

pub fn run(
    inputs: Receiver<Input>,
    out: UnboundedSender<Utterance>,
    cipher: Option<Aes128Gcm>,
    sif: Vec<u8>,
    mut silero: Silero,
) {
    let mut tracks: HashMap<u16, Track> = HashMap::new();
    let emit = |track: u16, u: Option<(f64, Vec<i16>)>| {
        if let Some((at, pcm)) = u {
            let _ = out.send(Utterance { track, at, pcm });
        }
    };
    for input in inputs {
        match input {
            Input::Frame {
                track,
                seq,
                ts,
                payload,
            } => {
                let t = tracks.entry(track).or_insert_with(Track::new);
                for (at, pcm) in t.push(seq, ts, payload, cipher.as_ref(), &sif, &mut silero) {
                    emit(track, Some((at, pcm)));
                }
            }
            Input::Flush(which) => {
                for (&id, t) in tracks
                    .iter_mut()
                    .filter(|(id, _)| which.is_none_or(|w| w == **id))
                {
                    emit(id, t.end_speech(true));
                }
                if let Some(id) = which {
                    tracks.remove(&id);
                }
            }
        }
    }
    for (id, t) in tracks.iter_mut() {
        emit(*id, t.end_speech(true));
    }
}

impl Track {
    fn new() -> Self {
        Self {
            decoder: opus::Decoder::new(RATE as u32, opus::Channels::Mono).expect("opus decoder"),
            next: None,
            held: HashMap::new(),
            origin: None,
            produced: 0,
            last_len: RATE / 50,
            vad: State::default(),
            pending: Vec::new(),
            prefix: VecDeque::new(),
            speech: None,
        }
    }

    /// One packet in; any utterances it completes out, in order.
    fn push(
        &mut self,
        seq: u16,
        ts: u32,
        payload: Vec<u8>,
        cipher: Option<&Aes128Gcm>,
        sif: &[u8],
        silero: &mut Silero,
    ) -> Vec<(f64, Vec<i16>)> {
        let next = *self.next.get_or_insert(seq);
        if (seq.wrapping_sub(next) as i16) < 0 {
            return Vec::new(); // a duplicate, or later than we waited for
        }
        self.held.insert(seq, (ts, payload));
        let mut done = Vec::new();
        loop {
            let next = self.next.unwrap();
            if let Some((ts, payload)) = self.held.remove(&next) {
                if let Some(opus) = self.open(&payload, cipher, sif) {
                    let pcm = self.decode(&opus, false);
                    self.feed(ts, &pcm, silero, &mut done);
                }
            } else if self.held.len() >= REORDER {
                // Lost: recover it from the next packet's in-band FEC, or conceal it.
                let fec = self
                    .held
                    .get(&next.wrapping_add(1))
                    .and_then(|(_, p)| self.open(p, cipher, sif));
                let pcm = self.decode(fec.as_deref().unwrap_or(&[]), fec.is_some());
                self.feed_untimed(&pcm, silero, &mut done);
            } else {
                break;
            }
            self.next = Some(next.wrapping_add(1));
        }
        done
    }

    fn open(&self, payload: &[u8], cipher: Option<&Aes128Gcm>, sif: &[u8]) -> Option<Vec<u8>> {
        match decrypt_frame(cipher, payload, sif)? {
            Ok(opus) => Some(opus),
            Err(e) => {
                tracing::debug!(error = %e, "frame_dropped");
                None
            }
        }
    }

    fn decode(&mut self, opus: &[u8], fec: bool) -> Vec<i16> {
        let mut pcm = vec![
            0i16;
            if opus.is_empty() || fec {
                self.last_len
            } else {
                RATE * 120 / 1000
            }
        ];
        match self.decoder.decode(opus, &mut pcm, fec) {
            Ok(n) => {
                pcm.truncate(n);
                if !opus.is_empty() && !fec {
                    self.last_len = n;
                }
                pcm
            }
            Err(_) => Vec::new(),
        }
    }

    /// Decoded samples at RTP timestamp `ts`: silence fills a timestamp jump, so speech keeps its
    /// wall-clock time.
    fn feed(&mut self, ts: u32, pcm: &[i16], silero: &mut Silero, done: &mut Vec<(f64, Vec<i16>)>) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs_f64();
        let (ts0, _) = *self
            .origin
            .get_or_insert((ts, now - self.produced as f64 / RATE as f64));
        let at = ts.wrapping_sub(ts0) as u64 / 3;
        if at > self.produced + MAX_FILL as u64 {
            done.extend(self.end_speech(false));
            self.produced = at;
        } else if at > self.produced {
            self.feed_untimed(&vec![0; (at - self.produced) as usize], silero, done);
        }
        self.feed_untimed(pcm, silero, done);
    }

    fn feed_untimed(&mut self, pcm: &[i16], silero: &mut Silero, done: &mut Vec<(f64, Vec<i16>)>) {
        self.pending.extend(pcm.iter().map(|&s| s as f32 / 32768.0));
        self.produced += pcm.len() as u64;
        while self.pending.len() >= WINDOW {
            let window: [f32; WINDOW] = self
                .pending
                .drain(..WINDOW)
                .collect::<Vec<_>>()
                .try_into()
                .unwrap();
            let p = silero.probability(&mut self.vad, &window).unwrap_or(0.0);
            let samples: Vec<i16> = window.iter().map(|&s| (s * 32768.0) as i16).collect();
            let end = self.produced - self.pending.len() as u64;
            match &mut self.speech {
                None => {
                    self.prefix.extend(&samples);
                    let excess = self.prefix.len().saturating_sub(PREFIX);
                    self.prefix.drain(..excess);
                    if p >= ACTIVATION {
                        let pcm: Vec<i16> = self.prefix.drain(..).collect();
                        self.speech = Some(Speech {
                            start: end - pcm.len() as u64,
                            pcm,
                            voiced: WINDOW,
                            silence: 0,
                        });
                    }
                }
                Some(s) => {
                    s.pcm.extend(&samples);
                    if p >= ACTIVATION {
                        s.voiced += WINDOW;
                        s.silence = 0;
                    } else if p < DEACTIVATION {
                        s.silence += WINDOW;
                    }
                    if s.silence >= MIN_SILENCE || s.pcm.len() >= MAX_UTTERANCE {
                        done.extend(self.end_speech(false));
                    }
                }
            }
        }
    }

    /// The utterance in progress, if it had enough speech in it.
    fn end_speech(&mut self, flush: bool) -> Option<(f64, Vec<i16>)> {
        if flush {
            self.pending.clear();
        }
        let s = self.speech.take()?;
        let origin = self.origin.map_or(0.0, |(_, wall)| wall);
        (s.voiced >= MIN_SPEECH).then(|| (origin + s.start as f64 / RATE as f64, s.pcm))
    }
}

#[cfg(test)]
mod tests;
