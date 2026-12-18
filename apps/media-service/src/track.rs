//! One participant's audio as it arrives, and what they say in it.

use crate::audio::{Packet, cut, decode, samples_between, wav};
use crate::crypto::{CallKey, b64, seal, unb64};
use crate::speech::{self, State};
use crate::vad::Silero;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;

#[derive(Deserialize)]
pub struct Audio {
    /// The call key, as the encryption service encrypted it for this service. In the first message.
    pub key: Option<String>,
    /// Names the recogniser should expect, when they have changed.
    pub hints: Option<Vec<String>>,
    /// The frames after the last message's, in order.
    pub frames: Vec<Frame>,
    /// No more audio is coming: end the speech in progress.
    pub end: bool,
}

#[derive(Deserialize)]
pub struct Frame {
    pub seq: u16,
    pub ts: u32,
    /// The RTP payload as LiveKit delivered it, base64.
    pub payload: String,
}

#[derive(Serialize)]
pub struct Heard {
    pub speech: Vec<Utterance>,
    /// No later utterance needs a frame from before this RTP timestamp: the agent can drop them.
    pub keep: u32,
}

#[derive(Serialize)]
pub struct Utterance {
    /// The RTP timestamp it starts at.
    pub start: u32,
    /// `{ audio: base64 WAV, hints }`, encrypted for the egress gateway, base64.
    pub sealed: String,
}

pub struct Track {
    key: Arc<CallKey>,
    aad: String,
    hints: Vec<String>,
    /// What an utterance may still need.
    packets: Vec<Packet>,
    state: Option<State>,
}

impl Track {
    pub fn new(call_id: &str, key: Arc<CallKey>) -> Self {
        Self {
            key,
            aad: format!("stt/v1|{call_id}"),
            hints: Vec::new(),
            packets: Vec::new(),
            state: None,
        }
    }

    pub fn hear(
        &mut self,
        silero: &mut Silero,
        gateway_key: &[u8; 32],
        audio: Audio,
    ) -> Result<Heard> {
        if let Some(hints) = audio.hints {
            self.hints = hints;
        }
        let last = audio.frames.last().map_or(0, |f| f.ts);
        for Frame { seq, ts, payload } in audio.frames {
            match self.key.open_frame(&unb64(&payload)?) {
                Ok(opus) => self.packets.push(Packet { seq, ts, opus }),
                Err(e) => tracing::debug!(error = %e, "frame_dropped"),
            }
        }
        let Some(first) = self.packets.first() else {
            return Ok(Heard {
                speech: Vec::new(),
                keep: last,
            });
        };
        let mut state = self.state.take().unwrap_or_else(|| State::at(first.ts));
        let new = decode(&self.packets[self.before(state.resume())..])?;
        let found = speech::find(silero, &mut state, &new, audio.end)?;
        let utterance = |range: &speech::Range| -> Result<Utterance> {
            let pcm = cut(&decode(&self.packets[..self.before(range.end)])?, range);
            let plain = json!({ "audio": b64(&wav(&pcm)), "hints": self.hints }).to_string();
            let sealed = seal(gateway_key, plain.as_bytes(), self.aad.as_bytes());
            Ok(Utterance {
                start: range.start,
                sealed: b64(&sealed),
            })
        };
        let speech = found.iter().map(utterance).collect::<Result<_>>()?;
        let keep = state.keep();
        self.packets.drain(..self.before(keep));
        self.state = Some(state);
        Ok(Heard { speech, keep })
    }

    /// How many packets are from before `ts`.
    fn before(&self, ts: u32) -> usize {
        self.packets
            .partition_point(|p| samples_between(p.ts, ts) > 0)
    }
}

#[cfg(test)]
mod tests;
