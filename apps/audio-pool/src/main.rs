//! audio-pool: the only service that holds a call's keys. A call-receiver, which joins the room
//! without them, forwards the call's still-encrypted audio here over one WebSocket; the pool
//! decrypts it, finds speech, has the egress gateway transcribe it, publishes captions and stores
//! the sealed transcript. It reaches only the backend, the gateway and the bucket. See README.md.

mod backend;
mod crypto;
mod media;
mod session;
mod storage;
mod stt;
mod transcript;
mod vad;

use anyhow::{Context, Result, ensure};
use axum::extract::{Path, State, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Router, routing::get};
use std::sync::Arc;
use std::time::Duration;
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::Semaphore;

pub struct App {
    transit: Arc<crypto::Transit>,
    gateway: Arc<stt::Gateway>,
    backend: backend::Backend,
    bucket: storage::Bucket,
    silero_model: String,
    receiver_token: String,
    /// Calls this pod takes at once; past it, a receiver is told to try another pod.
    slots: Arc<Semaphore>,
    /// Set when the pod is stopping: each call is handed to another pod.
    stopping: tokio::sync::watch::Sender<bool>,
}

fn env(name: &str) -> Result<String> {
    std::env::var(name)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .with_context(|| format!("{name} is required"))
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    ensure!(
        transcript_crypto::AVAILABLE,
        "this build has the public transcript-crypto stub: it cannot seal transcripts"
    );
    let http = reqwest::Client::new();
    let max_calls = std::env::var("MAX_CALLS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(32);
    let app = Arc::new(App {
        transit: Arc::new(crypto::Transit::parse(
            &env("AUDIO_TRANSIT_CLIENT_KEY")?,
            &env("AUDIO_TRANSIT_SERVER_KEYS")?,
        )?),
        gateway: Arc::new(stt::Gateway {
            http: http.clone(),
            url: env("GATEWAY_URL")?,
            point: crypto::public_point(&env("GATEWAY_PUBLIC_KEY")?)?,
        }),
        backend: backend::Backend {
            http: http.clone(),
            url: env("BACKEND_URL")?,
            api_key: env("TRANSCRIPTION_AGENT_API_KEY")?,
        },
        bucket: storage::Bucket::new(
            http,
            env("TRANSCRIPTION_BUCKET_NAME")?,
            std::env::var("STORAGE_EMULATOR_HOST").ok(),
        ),
        silero_model: env("SILERO_MODEL_PATH")?,
        receiver_token: env("AUDIO_POOL_TOKEN")?,
        slots: Arc::new(Semaphore::new(max_calls as usize)),
        stopping: tokio::sync::watch::channel(false).0,
    });
    vad::Silero::load(&app.silero_model)?; // fail at startup, not on the first call
    let router = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/calls/{call_id}", get(call))
        .with_state(app.clone());
    let listener = tokio::net::TcpListener::bind(
        std::env::var("LISTEN_ADDR").unwrap_or_else(|_| "0.0.0.0:8090".into()),
    )
    .await?;
    tracing::info!(addr = %listener.local_addr()?, "audio_pool_listening");
    let mut term = signal(SignalKind::terminate())?;
    let stopped = {
        let app = app.clone();
        async move {
            tokio::select! { _ = term.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
            tracing::info!(
                calls = max_calls as usize - app.slots.available_permits(),
                "audio_pool_stopping"
            );
            app.stopping.send_replace(true);
        }
    };
    axum::serve(listener, router)
        .with_graceful_shutdown(stopped)
        .await?;
    // Calls are upgraded connections, which the server does not wait for: wait until each one has
    // moved to another pod and stored what it held here (within the pod's grace period).
    let _ = tokio::time::timeout(Duration::from_secs(50), app.slots.acquire_many(max_calls)).await;
    Ok(())
}

async fn call(
    State(app): State<Arc<App>>,
    Path(call_id): Path<String>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if headers.get("authorization").and_then(|v| v.to_str().ok())
        != Some(&format!("Bearer {}", app.receiver_token))
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Ok(slot) = app.slots.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    ws.max_message_size(1 << 20)
        .on_upgrade(move |socket| async move {
            session::run(app, call_id, socket).await;
            drop(slot);
        })
}
