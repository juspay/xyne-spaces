//! One call, over the WebSocket its receiver opened. The receiver sends
//!
//!   text   {"type":"start","dispatchId":id,"sifTrailer":b64,"metadata":"<room metadata>"}
//!          {"type":"track","track":n,"participant":identity,"name":display name}
//!          {"type":"untrack","track":n}
//!          {"type":"metadata","metadata":"<room metadata>"}
//!          {"type":"end"}
//!   binary track u16 ‖ seq u16 ‖ RTP timestamp u32 ‖ the encrypted frame (big-endian)
//!
//! and gets back data packets to publish to the room, reliably: `{"type":"data","iv","keyIndex",
//! "value"}` (an E2EE `EncryptedPacket`) or, in a call without E2EE, `{"type":"data","topic",
//! "payload"}`; once the transcript is stored at the end, `{"type":"done"}`; and, when this pod is
//! stopping, `{"type":"reconnect"}`: the receiver sends `{"type":"moved"}` (no more frames here)
//! and redials, reaching another pod, while this one finishes, stores what it holds and closes.
//! Until then the receiver keeps publishing what this socket brings.

use crate::crypto::{b64, encrypt_data, frame_cipher, unb64};
use crate::media::{self, Input, Utterance};
use crate::storage::Put;
use crate::transcript::{self, document, entry, merge, safe_call_id, sealed_path};
use crate::{App, vad::Silero};
use aes_gcm::Aes128Gcm;
use anyhow::{Context, Result};
use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use transcript_crypto::ObjectKey;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Event {
    Start {
        #[serde(rename = "dispatchId")]
        dispatch_id: String,
        #[serde(rename = "sifTrailer")]
        sif_trailer: String,
        metadata: String,
    },
    Track {
        track: u16,
        participant: String,
        name: String,
    },
    Untrack {
        track: u16,
    },
    Metadata {
        metadata: String,
    },
    End,
    Moved,
}

struct Speaker {
    identity: String,
    name: String,
}

struct Transcript {
    key: ObjectKey,
    path: String,
    key_id: String,
    wrapped_key: String,
    entries: Vec<Value>,
    generation: i64,
    dirty: bool,
    stats: Option<Value>,
}

pub async fn run(app: Arc<App>, call_id: String, socket: WebSocket) {
    if let Err(e) = serve(&app, &call_id, socket).await {
        tracing::error!(call_id, error = %format!("{e:#}"), "call_failed");
    }
}

async fn serve(app: &App, call_id: &str, socket: WebSocket) -> Result<()> {
    let (mut tx, mut rx) = socket.split();
    let Some(Ok(Message::Text(first))) = rx.next().await else {
        anyhow::bail!("no start message")
    };
    let Event::Start {
        dispatch_id,
        sif_trailer,
        metadata,
    } = serde_json::from_str(&first)?
    else {
        anyhow::bail!("first message is not start")
    };

    let keys = app
        .backend
        .call_keys(&app.transit, call_id, &dispatch_id)
        .await?;
    let cipher = keys.call_key.as_deref().map(frame_cipher);
    let key = transcript_crypto::call_storage_key_from_grant(
        &app.transit.scalar(),
        app.transit.server_point(keys.grant_version)?,
        &keys.grant,
        call_id,
        &keys.wrapped_key,
    )?;
    let mut transcript = Transcript::load(app, call_id, key, keys.wrapped_key).await?;
    tracing::info!(
        call_id,
        resumed_entries = transcript.entries.len(),
        "call_started"
    );

    let (frames_tx, inputs) = std::sync::mpsc::channel();
    let mut frames = Some(frames_tx);
    let (utterances_tx, mut utterances) = mpsc::unbounded_channel::<Utterance>();
    let silero = Silero::load(&app.silero_model)?;
    let (media_cipher, sif) = (cipher.clone(), unb64(&sif_trailer)?);
    let cipher = cipher.as_ref();
    std::thread::spawn(move || media::run(inputs, utterances_tx, media_cipher, sif, silero));

    let (texts_tx, mut texts) = mpsc::unbounded_channel::<(u16, f64, String)>();
    let mut speakers: HashMap<u16, Speaker> = HashMap::new();
    let mut enabled = transcription_enabled(&metadata);
    let (mut in_flight, mut media_done, mut call_ended, mut handing_over) =
        (0usize, false, false, false);
    tx.send(state_packet(cipher, enabled)).await?;
    // A new line is stored within a second (the agent stores each one), at most one write a
    // second: the bucket's limit for one object.
    let mut stopping = app.stopping.subscribe();
    let mut upload = tokio::time::interval(Duration::from_secs(1));
    upload.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    // Until the receiver is gone, the media thread has ended its last utterance, and every
    // utterance has its text.
    while !media_done || in_flight > 0 {
        tokio::select! {
            msg = rx.next(), if frames.is_some() => {
                let to_media = frames.as_ref().unwrap();
                match msg {
                    Some(Ok(Message::Binary(b))) if enabled && b.len() > 8 => {
                        let (track, seq, ts) = (u16::from_be_bytes([b[0], b[1]]), u16::from_be_bytes([b[2], b[3]]), u32::from_be_bytes([b[4], b[5], b[6], b[7]]));
                        to_media.send(Input::Frame { track, seq, ts, payload: b[8..].to_vec() })?;
                    }
                    Some(Ok(Message::Text(t))) => match serde_json::from_str(&t)? {
                        Event::Track { track, participant, name } => { speakers.insert(track, Speaker { identity: participant, name }); }
                        Event::Untrack { track } => to_media.send(Input::Flush(Some(track)))?,
                        Event::Metadata { metadata } => {
                            let now = transcription_enabled(&metadata);
                            if now != enabled {
                                enabled = now;
                                if !enabled { to_media.send(Input::Flush(None))?; }
                                tracing::info!(call_id, enabled, "transcription_toggled");
                                tx.send(state_packet(cipher, enabled)).await?;
                            }
                        }
                        Event::End => (call_ended, frames) = (true, None),
                        // The receiver took the call to another pod: this socket only carries
                        // what this pod still sends (the last captions), then closes.
                        Event::Moved => frames = None,
                        Event::Start { .. } => anyhow::bail!("start sent twice"),
                    },
                    Some(Ok(_)) => {}
                    // The receiver went away mid-call: keep what was said; its next session resumes from it.
                    None | Some(Err(_)) => frames = None,
                }
            }
            u = utterances.recv(), if !media_done => match u {
                Some(u) => {
                    in_flight += 1;
                    let (gateway, transit, target, texts_tx, id) = (app.gateway.clone(), app.transit.clone(), keys.stt_target.clone(), texts_tx.clone(), call_id.to_owned());
                    let hints: Vec<String> = speakers.values().map(|s| s.name.clone()).filter(|n| !n.is_empty()).collect();
                    tokio::spawn(async move {
                        let text = gateway.transcribe(&transit, &target, &id, &u.pcm, &hints).await.unwrap_or_else(|e| {
                            tracing::warn!(call_id = id, error = %format!("{e:#}"), "stt_failed");
                            String::new()
                        });
                        let _ = texts_tx.send((u.track, u.at, text));
                    });
                }
                None => media_done = true,
            },
            Some((track, at, text)) = texts.recv() => {
                in_flight -= 1;
                let Some(speaker) = speakers.get(&track).filter(|_| !text.is_empty()) else { continue };
                let e = entry(&speaker.name, &text, at, &speaker.identity);
                if merge(&mut transcript.entries, e.clone()) {
                    transcript.dirty = true;
                    let _ = tx.send(data_message(cipher, "transcriptions", &e)).await;
                    tracing::info!(call_id, entries = transcript.entries.len(), "transcription_generated");
                }
            }
            _ = upload.tick() => transcript.store(app, call_id).await,
            // The pod is stopping: the receiver moves the call to another pod. Frames keep coming
            // until it closes this socket; then the media thread ends its utterances as at a leave.
            Ok(()) = async { stopping.wait_for(|s| *s).await.map(drop) }, if frames.is_some() && !handing_over => {
                handing_over = true;
                let _ = tx.send(Message::Text(json!({ "type": "reconnect" }).to_string().into())).await;
            }
        }
    }
    transcript.dirty |= transcript.stats.is_none() && !transcript.entries.is_empty();
    transcript.store(app, call_id).await;
    if !call_ended {
        tracing::info!(
            call_id,
            entries = transcript.entries.len(),
            handing_over,
            "receiver_left"
        );
        return Ok(());
    }
    let report = match &transcript.stats {
        _ if transcript.entries.is_empty() => json!({ "hasTranscript": false }),
        Some(stats) if !transcript.dirty => {
            json!({ "hasTranscript": true, "sealed": { "path": transcript.path, "wrappedKey": transcript.wrapped_key, "stats": stats } })
        }
        _ => anyhow::bail!("the transcript could not be stored"),
    };
    app.backend.transcript_ready(call_id, report).await?;
    let _ = tx
        .send(Message::Text(json!({ "type": "done" }).to_string().into()))
        .await;
    tracing::info!(call_id, entries = transcript.entries.len(), "call_finished");
    Ok(())
}

impl Transcript {
    /// The call's stored transcript, if an earlier session or pod wrote one: this one continues it.
    async fn load(app: &App, call_id: &str, key: ObjectKey, wrapped_key: String) -> Result<Self> {
        let safe = safe_call_id(call_id);
        let mut t = Self {
            key,
            path: sealed_path(&safe),
            key_id: transcript_crypto::transcript_key_id(call_id),
            wrapped_key,
            entries: Vec::new(),
            generation: 0,
            dirty: false,
            stats: None,
        };
        t.reload(app).await?;
        Ok(t)
    }

    async fn reload(&mut self, app: &App) -> Result<()> {
        if let Some((blob, generation)) = app.bucket.get(&self.path).await? {
            let doc: Value = serde_json::from_slice(&transcript_crypto::open_container(
                &self.key,
                &blob,
                &self.key_id,
            )?)?;
            for e in doc["entries"]
                .as_array()
                .context("stored transcript has no entries")?
            {
                merge(&mut self.entries, e.clone());
            }
            self.generation = generation;
        }
        Ok(())
    }

    /// Seals and stores the whole transcript when it changed; on a concurrent write, merges what
    /// the other writer stored and tries again.
    async fn store(&mut self, app: &App, call_id: &str) {
        for _ in 0..3 {
            if !self.dirty {
                return;
            }
            let (plain, stats) = document(&self.entries);
            let result = async {
                let blob = transcript_crypto::seal_container(&self.key, &self.key_id, &plain)?;
                let metadata = json!({ transcript::STATS_METADATA: stats.to_string(), transcript::WRAPPED_KEY_METADATA: self.wrapped_key });
                app.bucket.put(&self.path, blob, metadata, self.generation).await
            }
            .await;
            match result {
                Ok(Put::Stored(generation)) => {
                    (self.generation, self.dirty, self.stats) = (generation, false, Some(stats));
                    tracing::info!(
                        call_id,
                        entries = self.entries.len(),
                        "e2ee: pool_sealed_upload | plaintext_written=false"
                    );
                    return;
                }
                Ok(Put::Conflict) => {
                    if let Err(e) = self.reload(app).await {
                        tracing::error!(call_id, error = %format!("{e:#}"), "transcript_reload_failed");
                        return;
                    }
                }
                Err(e) => {
                    tracing::error!(call_id, error = %format!("{e:#}"), "transcript_upload_failed");
                    return;
                }
            }
        }
    }
}

/// Transcription is on unless the room metadata (set by the backend, host-only) turns it off.
fn transcription_enabled(metadata: &str) -> bool {
    serde_json::from_str::<Value>(metadata)
        .ok()
        .and_then(|m| m["transcriptionEnabled"].as_bool())
        .unwrap_or(true)
}

fn state_packet(cipher: Option<&Aes128Gcm>, enabled: bool) -> Message {
    data_message(
        cipher,
        "ai-actions",
        &json!({ "type": "transcription_state", "enabled": enabled }),
    )
}

/// A data packet for everyone in the room, encrypted as the room's clients expect.
fn data_message(cipher: Option<&Aes128Gcm>, topic: &str, payload: &Value) -> Message {
    let payload = payload.to_string();
    let message = match cipher {
        Some(cipher) => {
            let (iv, value) = encrypt_data(cipher, topic, payload.as_bytes());
            json!({ "type": "data", "iv": b64(&iv), "keyIndex": 0, "value": b64(&value) })
        }
        None => json!({ "type": "data", "topic": topic, "payload": b64(payload.as_bytes()) }),
    };
    Message::Text(message.to_string().into())
}
