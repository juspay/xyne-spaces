//! Xyne Colleague's audio: the colleague (`apps/call-agent-backend/colleague`) holds no key, so this
//! service opens what it hears and makes what it says. Over one WebSocket per call, GET
//! /calls/{callId}/voice:
//!
//! - hearing: the person in control's encrypted frames come in; their turns go out as 24 kHz chunks
//!   sealed for the egress gateway under the stream's `voice-in/v1` key, which the gateway gives to
//!   Ming. Each answer says whether they are speaking now, so the colleague can stop talking.
//! - speaking: Ming's reply comes in as chunks the gateway sealed under the `voice-out/v1` key; it
//!   goes out as Opus frames encrypted with the call's key, which the colleague publishes as they are.
//!
//! K, the stream's key, is the encryption service's (`mediaVoiceKey`): a new one for each Ming
//! session. Neither the turns nor the replies are ever readable to the colleague.

use crate::audio::RATE;
use crate::crypto::{CallKey, VoiceKey, b64, unb64};
use crate::speech::TURN;
use crate::track::{Frame, Track};
use crate::vad::Silero;
use anyhow::{Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

/// Ming's audio, both ways: 16-bit mono at 24 kHz.
pub const MING_RATE: usize = 24_000;
/// A turn goes to the gateway in chunks of 200 ms, as the colleague sent Ming its turns before.
const CHUNK: usize = MING_RATE / 5;
/// The reply goes out in Opus frames of 20 ms.
const FRAME: usize = MING_RATE / 50;
/// Opus's own bound on one packet.
const MAX_PACKET: usize = 4000;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Message {
    /// The first: the call key and the first stream's K, as the encryption service sealed them.
    Start {
        key: String,
        #[serde(rename = "voiceKey")]
        voice_key: String,
    },
    /// A new Ming session's K.
    VoiceKey {
        #[serde(rename = "voiceKey")]
        voice_key: String,
    },
    /// The person in control's frames after the last message's. `reset`: someone else now has
    /// control, or the same person's track started again.
    Hear {
        frames: Vec<Frame>,
        #[serde(default)]
        end: bool,
        #[serde(default)]
        reset: bool,
    },
    /// A chunk of Ming's reply, as the gateway sent it.
    Say { seq: u64, data: String },
    /// The reply is over: what is left of it goes out.
    SayEnd,
    /// Stop speaking: what is left of the reply is dropped.
    Drop,
}

pub struct Voice {
    call_id: String,
    key: Arc<CallKey>,
    stream: VoiceKey,
    track: Track,
    /// The next chunk's number on this stream, to the gateway.
    seq_in: u64,
    /// The last reply chunk's, from the gateway: they come in order.
    last_out: Option<u64>,
    encoder: opus::Encoder,
    /// Reply samples short of a frame.
    pending: Vec<i16>,
}

impl Voice {
    pub fn new(call_id: &str, key: Arc<CallKey>, stream: VoiceKey) -> Result<Self> {
        Ok(Self {
            call_id: call_id.into(),
            track: Track::with(&TURN, call_id, key.clone()),
            key,
            stream,
            seq_in: 0,
            last_out: None,
            encoder: encoder()?,
            pending: Vec::new(),
        })
    }

    /// The next Ming session: its chunks are numbered from 0 again.
    pub fn set_stream(&mut self, stream: VoiceKey) -> Result<()> {
        self.stream = stream;
        self.seq_in = 0;
        self.last_out = None;
        self.drop_reply()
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
                    json!({ "seq": seq, "data": b64(&self.stream.seal_in(seq, &bytes)) })
                })
                .collect();
            turns.push(json!({ "ms": pcm.len() * 1000 / RATE, "chunks": chunks }));
        }
        Ok(
            json!({ "type": "heard", "speaking": self.track.speaking(), "turns": turns, "keep": keep }),
        )
    }

    /// `{type:"frames", frames: [base64 encrypted Opus frame], ms}`: what of the reply makes whole frames.
    pub fn say(&mut self, seq: u64, data: &str) -> Result<Value> {
        if self.last_out.is_some_and(|last| seq <= last) {
            bail!("reply chunk {seq} is out of order");
        }
        self.last_out = Some(seq);
        let pcm = self.stream.open_out(seq, &unb64(data)?)?;
        ensure!(pcm.len() % 2 == 0, "the reply chunk is not 16-bit audio");
        self.pending.extend(
            pcm.as_chunks::<2>()
                .0
                .iter()
                .map(|b| i16::from_le_bytes(*b)),
        );
        self.frames(false)
    }

    /// The rest of the reply, its last frame filled with silence.
    pub fn say_end(&mut self) -> Result<Value> {
        self.frames(true)
    }

    pub fn drop_reply(&mut self) -> Result<()> {
        self.pending.clear();
        // A new encoder: the next reply owes nothing to this one's.
        self.encoder = encoder()?;
        Ok(())
    }

    fn frames(&mut self, all: bool) -> Result<Value> {
        if all && !self.pending.is_empty() {
            let whole = self.pending.len().div_ceil(FRAME) * FRAME;
            self.pending.resize(whole, 0);
        }
        let whole = self.pending.len() / FRAME * FRAME;
        let mut frames = Vec::new();
        let mut packet = [0u8; MAX_PACKET];
        for frame in self.pending[..whole].chunks(FRAME) {
            let n = self.encoder.encode(frame, &mut packet)?;
            frames.push(b64(&self.key.seal_frame(&packet[..n])));
        }
        self.pending.drain(..whole);
        let ms = frames.len() * FRAME * 1000 / MING_RATE;
        Ok(json!({ "type": "frames", "frames": frames, "ms": ms }))
    }
}

fn encoder() -> Result<opus::Encoder> {
    Ok(opus::Encoder::new(
        MING_RATE as u32,
        opus::Channels::Mono,
        opus::Application::Voip,
    )?)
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
