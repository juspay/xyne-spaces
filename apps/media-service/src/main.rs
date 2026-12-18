//! media-service: a call's audio, and nothing else. It is the only service in the transcription
//! pipeline that can open the call's audio, and it answers the call agent's requests without
//! keeping anything between them or calling anyone:
//!
//!   POST /calls/{callId}/speech     encrypted frames in, the stretches of speech in them out
//!   POST /calls/{callId}/utterance  one stretch's frames in, its audio out, encrypted for the
//!                                   egress gateway
//!
//! See README.md.

mod audio;
mod crypto;
mod speech;
mod vad;

use anyhow::{Context, Result};
use audio::{Frame, decode};
use axum::extract::{DefaultBodyLimit, Path, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use crypto::{CallKey, Transit, b64};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use speech::Range;
use std::sync::Arc;
use std::time::Duration;
use tokio::signal::unix::{SignalKind, signal};
use vad::Silero;

struct App {
    transit: Transit,
    /// The key shared with the egress gateway, for utterances.
    gateway_key: [u8; 32],
    /// Opening a call key takes tens of milliseconds: each pod keeps the ones in use.
    call_keys: moka::sync::Cache<String, Arc<CallKey>>,
    silero_model: String,
    token: String,
}

#[derive(Deserialize)]
struct SpeechRequest {
    /// The call key, as the encryption service encrypted it for this service.
    key: String,
    /// The previous answer's `state`; none for a track's first request.
    state: Option<String>,
    /// From the previous answer's `resume` on, in order.
    frames: Vec<Frame>,
    /// No more audio is coming: end the speech in progress.
    #[serde(default)]
    end: bool,
}

#[derive(Serialize)]
struct SpeechAnswer {
    state: String,
    speech: Vec<Range>,
    /// The next request starts with the frame at this RTP timestamp…
    resume: u32,
    /// …and no utterance will need one from before this.
    keep: u32,
}

#[derive(Deserialize)]
struct UtteranceRequest {
    key: String,
    frames: Vec<Frame>,
    #[serde(flatten)]
    range: Range,
    /// Names the recogniser should expect.
    hints: Vec<String>,
}

enum Failure {
    Refused(anyhow::Error),
    Internal(anyhow::Error),
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let (status, error) = match self {
            Self::Refused(e) => (StatusCode::BAD_REQUEST, e),
            Self::Internal(e) => (StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        tracing::warn!(status = status.as_u16(), error = %format!("{error:#}"), "request_failed");
        (status, Json(json!({ "error": error.to_string() }))).into_response()
    }
}

fn main() -> Result<()> {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env();
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(filter.unwrap_or_else(|_| "info,ort=warn".into()))
        .init();
    let transit = Transit::parse(
        &env("MEDIA_TRANSIT_CLIENT_KEY")?,
        &env("MEDIA_TRANSIT_SERVER_KEYS")?,
    )?;
    let app = Arc::new(App {
        gateway_key: transit.gateway_key(&env("GATEWAY_PUBLIC_KEY")?)?,
        transit,
        call_keys: moka::sync::Cache::builder()
            .max_capacity(10_000)
            .time_to_idle(Duration::from_secs(5 * 60))
            .build(),
        silero_model: env("SILERO_MODEL_PATH")?,
        token: env("MEDIA_SERVICE_TOKEN")?,
    });
    Silero::load(&app.silero_model)?; // fail at startup, not on the first call
    // All audio work runs on the blocking threads: one per core, each with its own loaded model.
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .max_blocking_threads(std::thread::available_parallelism()?.get())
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

/// The most one request may hold: the two minutes of frames the call agent keeps fit twice over.
const MAX_BODY: usize = 8 << 20;

async fn serve(app: Arc<App>) -> Result<()> {
    let router = Router::new()
        .route("/calls/{call_id}/speech", post(find_speech))
        .route("/calls/{call_id}/utterance", post(cut_utterance))
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn_with_state(app.clone(), authorize))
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

async fn authorize(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    let given = request.headers().get("authorization");
    let expected = format!("Bearer {}", app.token);
    // Digests compare in constant time with respect to the token.
    if given.is_none_or(|v| Sha256::digest(v.as_bytes()) != Sha256::digest(&expected)) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    next.run(request).await
}

async fn find_speech(
    State(app): State<Arc<App>>,
    Path(call_id): Path<String>,
    Json(request): Json<SpeechRequest>,
) -> Result<Json<SpeechAnswer>, Failure> {
    on_cpu(move || {
        let key = app.call_key(&call_id, &request.key)?;
        let state = request.state.map(|s| key.open_state(&s)).transpose();
        let state = state.map_err(Failure::Refused)?;
        let audio = decode(&key, &request.frames).map_err(Failure::Refused)?;
        let (state, speech) = vad::with(&app.silero_model, |silero| {
            speech::find(silero, state, &audio, request.end)
        })
        .map_err(Failure::Internal)?;
        Ok(Json(SpeechAnswer {
            speech,
            resume: state.resume(),
            keep: state.keep(),
            state: key.seal_state(&state).map_err(Failure::Internal)?,
        }))
    })
    .await
}

async fn cut_utterance(
    State(app): State<Arc<App>>,
    Path(call_id): Path<String>,
    Json(request): Json<UtteranceRequest>,
) -> Result<Json<serde_json::Value>, Failure> {
    on_cpu(move || {
        let key = app.call_key(&call_id, &request.key)?;
        let audio = decode(&key, &request.frames).map_err(Failure::Refused)?;
        let wav = audio::wav(&audio::cut(&audio, &request.range));
        let utterance = json!({ "audio": b64(&wav), "hints": request.hints }).to_string();
        let aad = format!("stt/v1|{call_id}");
        let sealed = crypto::seal(&app.gateway_key, utterance.as_bytes(), aad.as_bytes());
        Ok(Json(json!({ "utterance": b64(&sealed) })))
    })
    .await
}

async fn on_cpu<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Failure> + Send + 'static,
) -> Result<T, Failure> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| Failure::Internal(e.into()))?
}

impl App {
    fn call_key(&self, call_id: &str, sealed: &str) -> Result<Arc<CallKey>, Failure> {
        self.call_keys
            .try_get_with(format!("{call_id}|{sealed}"), || {
                self.transit.open_call_key(call_id, sealed).map(Arc::new)
            })
            .map_err(|e: Arc<anyhow::Error>| Failure::Refused(anyhow::anyhow!("{e:#}")))
    }
}
