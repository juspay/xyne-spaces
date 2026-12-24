//! media-service: a call's audio, and nothing else. It is the only service in the transcription
//! pipeline that can open the call's audio. The call agent streams it one participant's encrypted
//! frames over a WebSocket, GET /calls/{callId}/audio, and gets back what they said, piece by
//! piece, encrypted for the egress gateway. Xyne Colleague, which holds no key either, has
//! GET /calls/{callId}/voice: its turns out to Ming, Ming's replies back into the call (`voice.rs`).
//! See README.md.

mod audio;
mod crypto;
mod secrets;
mod speech;
mod track;
mod vad;
mod voice;

use anyhow::{Context, Result};
use axum::Router;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use crypto::{CallKey, Transit};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::time::Duration;
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::Semaphore;
use track::Track;
use vad::Silero;

/// The most one message may hold: the two minutes of frames the call agent keeps fit twice over.
const MAX_MESSAGE: usize = 8 << 20;
/// Participants per core: each takes about 1% of one.
const TRACKS_PER_CORE: usize = 80;
/// The agent sends several times a second, or closes: one silent this long is gone.
const GONE_AFTER: Duration = Duration::from_secs(30);

struct App {
    transit: Transit,
    /// The key shared with the egress gateway, for utterances and stream chunks.
    gateway_key: [u8; 32],
    /// Opening a call key takes tens of milliseconds: each pod keeps the ones in use.
    call_keys: moka::sync::Cache<String, Arc<CallKey>>,
    silero_model: String,
    token: String,
    /// One for each participant this pod still has room for.
    places: Arc<Semaphore>,
}

fn main() -> Result<()> {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env();
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(filter.unwrap_or_else(|_| "info,ort=warn".into()))
        .init();
    let transit = Transit::parse(
        &secrets::read("MEDIA_TRANSIT_CLIENT_KEY")?,
        &env("MEDIA_TRANSIT_SERVER_KEYS")?,
    )?;
    let cores = std::thread::available_parallelism()?.get();
    let app = Arc::new(App {
        gateway_key: transit.gateway_key(&env("GATEWAY_PUBLIC_KEY")?)?,
        transit,
        call_keys: moka::sync::Cache::builder()
            .max_capacity(10_000)
            .time_to_idle(Duration::from_secs(5 * 60))
            .build(),
        silero_model: env("SILERO_MODEL_PATH")?,
        token: secrets::read("MEDIA_SERVICE_TOKEN")?,
        places: Arc::new(Semaphore::new(cores * TRACKS_PER_CORE)),
    });
    Silero::load(&app.silero_model)?; // fail at startup, not on the first call
    // All audio work runs on the blocking threads: one per core, each with its own loaded model.
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .max_blocking_threads(cores)
        .thread_keep_alive(Duration::from_secs(60 * 60))
        .build()?
        .block_on(serve(app))
}

fn env(name: &str) -> Result<String> {
    std::env::var(name)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .with_context(|| format!("{name} is required"))
}

async fn serve(app: Arc<App>) -> Result<()> {
    let router = Router::new()
        .route("/calls/{call_id}/audio", get(connect))
        .route("/calls/{call_id}/voice", get(connect_voice))
        .route("/healthz", get(|| async { "ok" }))
        .with_state(app);
    let addr = std::env::var("LISTEN_ADDR").unwrap_or_else(|_| "0.0.0.0:8090".into());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(addr = %listener.local_addr()?, "media_service_listening");
    let mut term = signal(SignalKind::terminate())?;
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            tokio::select! { _ = term.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
        })
        .await?;
    Ok(())
}

async fn connect(
    State(app): State<Arc<App>>,
    Path(call_id): Path<String>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let place = match admit(&app, &headers) {
        Ok(place) => place,
        Err(status) => return status.into_response(),
    };
    let upgrade = upgrade.max_message_size(MAX_MESSAGE);
    upgrade.on_upgrade(async move |socket| {
        let _place = place;
        if let Err(e) = listen(app, &call_id, socket).await {
            tracing::warn!(call_id, error = %format!("{e:#}"), "track_failed");
        }
    })
}

async fn connect_voice(
    State(app): State<Arc<App>>,
    Path(call_id): Path<String>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let place = match admit(&app, &headers) {
        Ok(place) => place,
        Err(status) => return status.into_response(),
    };
    let upgrade = upgrade.max_message_size(MAX_MESSAGE);
    upgrade.on_upgrade(async move |socket| {
        let _place = place;
        if let Err(e) = converse(app, &call_id, socket).await {
            tracing::warn!(call_id, error = %format!("{e:#}"), "voice_failed");
        }
    })
}

/// The token, and a place on this pod.
fn admit(app: &App, headers: &HeaderMap) -> Result<tokio::sync::OwnedSemaphorePermit, StatusCode> {
    let expected = format!("Bearer {}", app.token);
    // Digests compare in constant time with respect to the token.
    let same = |v: &[u8]| Sha256::digest(v) == Sha256::digest(&expected);
    if !headers
        .get("authorization")
        .is_some_and(|v| same(v.as_bytes()))
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    app.places
        .clone()
        .try_acquire_owned()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

/// Answers each message with what it finished. On an error the connection closes, and the agent
/// opens another and sends again what was not answered for.
async fn listen(app: Arc<App>, call_id: &str, mut socket: WebSocket) -> Result<()> {
    let mut track = None;
    loop {
        let received = tokio::time::timeout(GONE_AFTER, socket.recv()).await;
        let text = match received.context("the agent is gone")?.transpose()? {
            Some(Message::Text(text)) => text,
            Some(Message::Close(_)) | None => return Ok(()),
            Some(_) => continue,
        };
        let (app, call_id) = (app.clone(), call_id.to_string());
        let work = move || -> Result<(Track, String)> {
            let audio: track::Audio = serde_json::from_str(&text)?;
            let mut track = match track {
                Some(track) => track,
                None => {
                    let key = audio
                        .key
                        .as_deref()
                        .context("the first message has no key")?;
                    Track::new(&call_id, app.call_key(&call_id, key)?, audio.stream)
                }
            };
            let heard = vad::with(&app.silero_model, |silero| {
                track.hear(silero, &app.gateway_key, audio)
            })?;
            Ok((track, serde_json::to_string(&heard)?))
        };
        let (next, heard) = tokio::task::spawn_blocking(work).await??;
        track = Some(next);
        socket.send(Message::Text(heard.into())).await?;
    }
}

/// Xyne Colleague's call: each message gets one answer (`voice.rs`). On an error the connection
/// closes; the colleague starts again with a new Ming session.
async fn converse(app: Arc<App>, call_id: &str, mut socket: WebSocket) -> Result<()> {
    let mut voice: Option<voice::Voice> = None;
    loop {
        let received = tokio::time::timeout(GONE_AFTER, socket.recv()).await;
        let text = match received.context("the colleague is gone")?.transpose()? {
            Some(Message::Text(text)) => text,
            Some(Message::Close(_)) | None => return Ok(()),
            Some(_) => continue,
        };
        let (app, call_id) = (app.clone(), call_id.to_string());
        let work = move || -> Result<(Option<voice::Voice>, String)> {
            let message: voice::Message = serde_json::from_str(&text)?;
            let mut voice = voice;
            let answer = if let voice::Message::Start { key, voice_key } = message {
                anyhow::ensure!(voice.is_none(), "started twice");
                let stream = app.transit.open_voice_key(&call_id, &voice_key, now_ms())?;
                voice = Some(voice::Voice::new(
                    &call_id,
                    app.call_key(&call_id, &key)?,
                    stream,
                )?);
                serde_json::json!({ "type": "started" })
            } else {
                let Some(v) = voice.as_mut() else {
                    anyhow::bail!("the first message must be start");
                };
                match message {
                    voice::Message::Start { .. } => unreachable!("handled above"),
                    voice::Message::VoiceKey { voice_key } => {
                        v.set_stream(app.transit.open_voice_key(
                            &call_id,
                            &voice_key,
                            now_ms(),
                        )?)?;
                        serde_json::json!({ "type": "ok" })
                    }
                    voice::Message::Hear { frames, end, reset } => {
                        vad::with(&app.silero_model, |silero| {
                            v.hear(silero, frames, end, reset)
                        })?
                    }
                    voice::Message::Say { seq, data } => v.say(seq, &data)?,
                    voice::Message::SayEnd => v.say_end()?,
                    voice::Message::Drop => {
                        v.drop_reply()?;
                        serde_json::json!({ "type": "ok" })
                    }
                }
            };
            Ok((voice, answer.to_string()))
        };
        let (next, answer) = tokio::task::spawn_blocking(work).await??;
        voice = next;
        socket.send(Message::Text(answer.into())).await?;
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

impl App {
    fn call_key(&self, call_id: &str, sealed: &str) -> Result<Arc<CallKey>> {
        self.call_keys
            .try_get_with(format!("{call_id}|{sealed}"), || {
                self.transit.open_call_key(call_id, sealed).map(Arc::new)
            })
            .map_err(|e: Arc<anyhow::Error>| anyhow::anyhow!("{e:#}"))
    }
}
