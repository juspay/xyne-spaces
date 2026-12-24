//! One participant's audio as it arrives, and what they say in it.

use crate::audio::{Packet, cut, decode, samples_between, shift, wav};
use crate::crypto::{CallKey, b64, random_id, seal, unb64};
use crate::speech::{self, Profile, Range, State, WARM_UP};
use crate::vad::Silero;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;

#[derive(Deserialize)]
pub struct Audio {
    /// The call key, as the encryption service encrypted it for this service. In the first message.
    pub key: Option<String>,
    /// In the first message: answer with `chunks` as speech goes on, not `speech` once it ends.
    #[serde(default)]
    pub stream: bool,
    /// Phrases the recogniser should expect, when they have changed.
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
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub chunks: Vec<Chunk>,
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

/// The next piece of one speech, for the egress gateway's stream of it.
#[derive(Serialize)]
pub struct Chunk {
    /// The RTP timestamp the speech starts at.
    pub start: u32,
    /// Names the speech; its chunks are numbered from 0, and the one with `end` is its last.
    pub stream: String,
    pub seq: u32,
    pub end: bool,
    /// `{ audio: base64 16 kHz LINEAR16, hints? }` (hints in chunk 0), encrypted for the egress
    /// gateway under `stt-stream/v1|<callId>|<stream>|<seq>|<end>`, base64.
    pub sealed: String,
    /// With the last chunk: the whole speech as an utterance's `sealed`, for when its stream failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
}

/// Speech found: its RTP timestamps and its 16 kHz samples.
pub type Found = Vec<(Range, Vec<i16>)>;

/// The speech being streamed.
struct Live {
    start: u32,
    id: String,
    seq: u32,
    /// Its audio before this RTP timestamp has been sent.
    sent_to: u32,
}

pub struct Track {
    profile: &'static Profile,
    key: Arc<CallKey>,
    call_id: String,
    stream: bool,
    hints: Vec<String>,
    /// What an utterance may still need.
    packets: Vec<Packet>,
    state: Option<State>,
    live: Option<Live>,
}

impl Track {
    pub fn new(call_id: &str, key: Arc<CallKey>, stream: bool) -> Self {
        Self {
            stream,
            ..Self::with(&speech::TRANSCRIBE, call_id, key)
        }
    }

    /// A track whose speech is cut by `profile`'s rules (Xyne Colleague's turns: `speech::TURN`).
    pub fn with(profile: &'static Profile, call_id: &str, key: Arc<CallKey>) -> Self {
        Self {
            profile,
            key,
            call_id: call_id.into(),
            stream: false,
            hints: Vec::new(),
            packets: Vec::new(),
            state: None,
            live: None,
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
        let Some((state, found)) = self.listen(silero, audio.frames, audio.end)? else {
            return Ok(Heard {
                speech: Vec::new(),
                chunks: Vec::new(),
                keep: last,
            });
        };
        let (mut speech, mut chunks) = (Vec::new(), Vec::new());
        if self.stream {
            for range in &found {
                // The speech being streamed ends here; one that ended before it was noticed goes whole.
                let from = match &self.live {
                    Some(live) if live.start == range.start => live.sent_to,
                    _ => self.go_live(range.start),
                };
                chunks.push(self.chunk(gateway_key, from, range.end, true)?);
            }
            if let Some(start) = state.speaking_since() {
                let from = match &self.live {
                    Some(live) if live.start == start => live.sent_to,
                    _ => self.go_live(start),
                };
                if samples_between(from, state.position()) > 0 {
                    chunks.push(self.chunk(gateway_key, from, state.position(), false)?);
                }
            }
        } else {
            speech = found
                .iter()
                .map(|range| self.utterance(gateway_key, range))
                .collect::<Result<_>>()?;
        }
        let keep = self.settle(state);
        Ok(Heard {
            speech,
            chunks,
            keep,
        })
    }

    /// Xyne Colleague's hearing: the speech `frames` finish, as raw samples, and the first RTP
    /// timestamp still needed.
    pub fn speech(
        &mut self,
        silero: &mut Silero,
        frames: Vec<Frame>,
        end: bool,
    ) -> Result<(Found, u32)> {
        let last = frames.last().map_or(0, |f| f.ts);
        let Some((state, found)) = self.listen(silero, frames, end)? else {
            return Ok((Vec::new(), last));
        };
        let found = found
            .into_iter()
            .map(|range| -> Result<_> {
                let pcm = cut(&decode(&self.packets[..self.before(range.end)])?, &range);
                Ok((range, pcm))
            })
            .collect::<Result<_>>()?;
        Ok((found, self.settle(state)))
    }

    /// Speech is going on now.
    pub fn speaking(&self) -> bool {
        self.state.as_ref().is_some_and(State::speaking)
    }

    /// Takes in `frames` (those that do not open are dropped) and finds the speech they finish:
    /// the state to put back with `settle`, and the speech. `None` before any frame has opened.
    fn listen(
        &mut self,
        silero: &mut Silero,
        frames: Vec<Frame>,
        end: bool,
    ) -> Result<Option<(State, Vec<Range>)>> {
        for Frame { seq, ts, payload } in frames {
            match self.key.open_frame(&unb64(&payload)?) {
                Ok(opus) => self.packets.push(Packet { seq, ts, opus }),
                Err(e) => tracing::debug!(error = %e, "frame_dropped"),
            }
        }
        let Some(first) = self.packets.first() else {
            return Ok(None);
        };
        let mut state = self
            .state
            .take()
            .unwrap_or_else(|| State::with(self.profile, first.ts));
        let new = decode(&self.packets[self.before(state.resume())..])?;
        let found = speech::find(silero, &mut state, &new, end)?;
        Ok(Some((state, found)))
    }

    /// Puts `state` back and drops the frames no later speech needs: returns where they start.
    fn settle(&mut self, state: State) -> u32 {
        let keep = state.keep();
        self.packets.drain(..self.before(keep));
        self.state = Some(state);
        keep
    }

    fn utterance(&self, gateway_key: &[u8; 32], range: &Range) -> Result<Utterance> {
        let pcm = cut(&decode(&self.packets[..self.before(range.end)])?, range);
        let plain = json!({ "audio": b64(&wav(&pcm)), "hints": self.hints }).to_string();
        let aad = format!("stt/v1|{}", self.call_id);
        Ok(Utterance {
            start: range.start,
            sealed: b64(&seal(gateway_key, plain.as_bytes(), aad.as_bytes())),
        })
    }

    /// Starts streaming the speech at `start`; returns where its audio starts.
    fn go_live(&mut self, start: u32) -> u32 {
        self.live = Some(Live {
            start,
            id: random_id(),
            seq: 0,
            sent_to: start,
        });
        start
    }

    /// The live speech's audio from `from` to `to`, sealed; `end` closes its stream.
    fn chunk(&mut self, gateway_key: &[u8; 32], from: u32, to: u32, end: bool) -> Result<Chunk> {
        let fallback = match &self.live {
            Some(live) if end => {
                let speech = Range {
                    start: live.start,
                    end: to,
                };
                Some(self.utterance(gateway_key, &speech)?.sealed)
            }
            _ => None,
        };
        // Decoded from a little earlier, for the decoder to settle, not from the speech's start.
        let packets = &self.packets[self.before(shift(from, -(WARM_UP as i64)))..self.before(to)];
        let pcm = cut(
            &decode(packets)?,
            &Range {
                start: from,
                end: to,
            },
        );
        let live = self
            .live
            .as_mut()
            .expect("a chunk belongs to the live speech");
        let mut plain =
            json!({ "audio": b64(&pcm.iter().flat_map(|s| s.to_le_bytes()).collect::<Vec<_>>()) });
        if live.seq == 0 {
            plain["hints"] = json!(self.hints);
        }
        let aad = format!(
            "stt-stream/v1|{}|{}|{}|{end}",
            self.call_id, live.id, live.seq
        );
        let chunk = Chunk {
            start: live.start,
            stream: live.id.clone(),
            seq: live.seq,
            end,
            sealed: b64(&seal(
                gateway_key,
                plain.to_string().as_bytes(),
                aad.as_bytes(),
            )),
            fallback,
        };
        live.seq += 1;
        live.sent_to = to;
        if end {
            self.live = None;
        }
        Ok(chunk)
    }

    /// How many packets are from before `ts`.
    fn before(&self, ts: u32) -> usize {
        self.packets
            .partition_point(|p| samples_between(p.ts, ts) > 0)
    }
}

#[cfg(test)]
mod tests;
