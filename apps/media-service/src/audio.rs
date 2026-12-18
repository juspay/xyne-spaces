//! From a track's encrypted Opus frames to 16 kHz samples on the track's RTP timeline.

use crate::crypto::{CallKey, unb64};
use anyhow::Result;
use serde::{Deserialize, Serialize};

pub const RATE: usize = 16_000;
/// Opus RTP timestamps run at 48 kHz.
const TICKS: i32 = 3;
/// Longest silence filled in for a timestamp jump (a sender pauses in silence); after a longer
/// one (mute) a new stretch starts.
pub const MAX_GAP: usize = RATE;
/// More packets lost in a row than this are silence, not worth concealing.
const MAX_CONCEALED: u16 = 5;

#[derive(Deserialize)]
pub struct Frame {
    pub seq: u16,
    pub ts: u32,
    /// The RTP payload as LiveKit delivered it, base64.
    pub payload: String,
}

/// RTP timestamps, the end exclusive.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct Range {
    pub start: u32,
    pub end: u32,
}

/// Samples without a long gap, the first at RTP timestamp `start`.
pub struct Stretch {
    pub start: u32,
    pub pcm: Vec<i16>,
}

/// Samples from RTP timestamp `from` to `to`; negative when `to` is earlier.
pub fn samples_between(from: u32, to: u32) -> i64 {
    (to.wrapping_sub(from) as i32 / TICKS) as i64
}

/// `ts` moved by `samples`.
pub fn shift(ts: u32, samples: i64) -> u32 {
    ts.wrapping_add((samples * TICKS as i64) as u32)
}

/// Decodes `frames`, which are in sequence order. A lost packet is recovered from the next one's
/// in-band FEC or concealed; one that does not decrypt counts as lost.
pub fn decode(key: &CallKey, frames: &[Frame]) -> Result<Vec<Stretch>> {
    let mut decoder = Decoder::new()?;
    let mut out: Vec<Stretch> = Vec::new();
    let mut previous = None;
    for frame in frames {
        let opus = match key.open_frame(&unb64(&frame.payload)?) {
            Ok(opus) => opus,
            Err(e) => {
                tracing::debug!(error = %e, "frame_dropped");
                continue;
            }
        };
        let lost = previous.map_or(0, |seq| frame.seq.wrapping_sub(seq).wrapping_sub(1));
        previous = Some(frame.seq);
        let (at, stretch) = match out.last_mut() {
            Some(s) if follows(s, frame.ts) => (samples_between(s.start, frame.ts) as usize, s),
            _ => {
                out.push(Stretch {
                    start: frame.ts,
                    pcm: Vec::new(),
                });
                (0, out.last_mut().expect("just pushed"))
            }
        };
        if !stretch.pcm.is_empty() && (1..=MAX_CONCEALED).contains(&lost) {
            for _ in 1..lost {
                stretch.pcm.extend(decoder.conceal(&[]));
            }
            stretch.pcm.extend(decoder.conceal(&opus));
        }
        // The frame belongs at its timestamp, whatever was concealed before it.
        stretch.pcm.resize(at, 0);
        stretch.pcm.extend(decoder.decode(&opus));
    }
    Ok(out)
}

fn follows(s: &Stretch, ts: u32) -> bool {
    (0..=(s.pcm.len() + MAX_GAP) as i64).contains(&samples_between(s.start, ts))
}

/// The samples of `audio` inside `range`.
pub fn cut(audio: &[Stretch], range: &Range) -> Vec<i16> {
    let inside = |s: &Stretch| {
        let at = |ts| samples_between(s.start, ts).clamp(0, s.pcm.len() as i64) as usize;
        s.pcm[at(range.start)..at(range.end).max(at(range.start))].to_vec()
    };
    audio.iter().flat_map(inside).collect()
}

/// A 16-bit mono WAV file.
pub fn wav(pcm: &[i16]) -> Vec<u8> {
    let data = (pcm.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend(b"RIFF");
    out.extend((36 + data).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes()); // PCM
    out.extend(1u16.to_le_bytes()); // mono
    out.extend((RATE as u32).to_le_bytes());
    out.extend((RATE as u32 * 2).to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(data.to_le_bytes());
    out.extend(pcm.iter().flat_map(|s| s.to_le_bytes()));
    out
}

struct Decoder {
    opus: opus::Decoder,
    /// Samples in the last packet: what a lost one is taken to have held.
    packet: usize,
}

impl Decoder {
    fn new() -> Result<Self> {
        Ok(Self {
            opus: opus::Decoder::new(RATE as u32, opus::Channels::Mono)?,
            packet: RATE / 50,
        })
    }

    fn decode(&mut self, packet: &[u8]) -> Vec<i16> {
        let pcm = self.run(packet, RATE * 120 / 1000, false);
        if !pcm.is_empty() {
            self.packet = pcm.len();
        }
        pcm
    }

    /// A lost packet, from the one after it (`next`), or guessed when that is empty.
    fn conceal(&mut self, next: &[u8]) -> Vec<i16> {
        self.run(next, self.packet, !next.is_empty())
    }

    /// A packet libopus refuses is as good as lost: it yields nothing.
    fn run(&mut self, packet: &[u8], capacity: usize, fec: bool) -> Vec<i16> {
        let mut pcm = vec![0; capacity];
        let samples = self.opus.decode(packet, &mut pcm, fec).unwrap_or(0);
        pcm.truncate(samples);
        pcm
    }
}

#[cfg(test)]
pub mod tests;
