//! Xyne Colleague's audio (GET /calls/{callId}/voice): the turns of the person in control, sealed
//! for the gateway with the key the two share (as the transcriber's speech is), so the colleague
//! relays them without hearing them. Ming's answer does not come back here: the gateway seals it for
//! the encryption service, which makes it call audio.

use crate::audio::RATE;
use crate::crypto::{CallKey, b64, seal};
use crate::speech::TURN;
use crate::track::{Frame, Track};
use crate::vad::Silero;
use anyhow::Result;
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

/// Ming's audio: 16-bit mono at 24 kHz.
pub const MING_RATE: usize = 24_000;
/// A turn goes to the gateway in chunks of 200 ms, as the colleague sent Ming its turns before.
const CHUNK: usize = MING_RATE / 5;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Message {
    /// The first: the call key, as the encryption service sealed it, and the Ming session the turns
    /// are for (the gateway's stream id, not secret: a wrong one only makes them fail to open there).
    Start { key: String, stream: String },
    /// The person in control's frames after the last message's. `reset`: someone else now has
    /// control, or the same person's track started again.
    Hear {
        frames: Vec<Frame>,
        #[serde(default)]
        end: bool,
        #[serde(default)]
        reset: bool,
    },
}

pub struct Voice {
    call_id: String,
    key: Arc<CallKey>,
    /// The gateway's Ming session the turns go to.
    stream: String,
    /// The key this service shares with the gateway.
    gateway_key: [u8; 32],
    track: Track,
    /// The next chunk's number on this stream, to the gateway.
    seq_in: u64,
}

impl Voice {
    pub fn new(call_id: &str, key: Arc<CallKey>, stream: &str, gateway_key: [u8; 32]) -> Self {
        Self {
            call_id: call_id.into(),
            track: Track::with(&TURN, call_id, key.clone()),
            key,
            stream: stream.into(),
            gateway_key,
            seq_in: 0,
        }
    }

    /// `{type:"heard", speaking, turns: [{ms, chunks: [{seq, data}]}], keep}`.
    pub fn hear(
        &mut self,
        silero: &mut Silero,
        frames: Vec<Frame>,
        end: bool,
        reset: bool,
    ) -> Result<Value> {
        if reset {
            self.track = Track::with(&TURN, &self.call_id, self.key.clone());
        }
        let (found, keep) = self.track.speech(silero, frames, end)?;
        let mut turns = Vec::new();
        for (_, pcm) in found {
            let chunks: Vec<Value> = upsample(&pcm)
                .chunks(CHUNK)
                .map(|chunk| {
                    let seq = self.seq_in;
                    self.seq_in += 1;
                    let bytes: Vec<u8> = chunk.iter().flat_map(|s| s.to_le_bytes()).collect();
                    json!({ "seq": seq, "data": b64(&self.seal_in(seq, &bytes)) })
                })
                .collect();
            turns.push(json!({ "ms": pcm.len() * 1000 / RATE, "chunks": chunks }));
        }
        Ok(
            json!({ "type": "heard", "speaking": self.track.speaking(), "turns": turns, "keep": keep }),
        )
    }

    /// A chunk of a turn for the gateway, bound to this call, its Ming session and its place.
    fn seal_in(&self, seq: u64, pcm: &[u8]) -> Vec<u8> {
        let aad = format!("voice-in/v1|{}|{}|{seq}", self.call_id, self.stream);
        seal(&self.gateway_key, pcm, aad.as_bytes())
    }
}

/// 16 kHz samples at 24 kHz, by linear interpolation: speech holds nothing above 8 kHz here.
pub fn upsample(pcm: &[i16]) -> Vec<i16> {
    let n = pcm.len() * MING_RATE / RATE;
    (0..n)
        .map(|j| {
            let at = j as f32 * RATE as f32 / MING_RATE as f32;
            let i = at as usize;
            let (a, b) = (pcm[i] as f32, pcm[(i + 1).min(pcm.len() - 1)] as f32);
            (a + (b - a) * (at - i as f32)).round() as i16
        })
        .collect()
}

#[cfg(test)]
mod tests;
