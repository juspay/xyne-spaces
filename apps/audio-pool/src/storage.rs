//! The transcript bucket over GCS's JSON API: whole-object reads and conditional writes, with
//! the pod's identity (metadata server) or, locally, a GCS emulator.

use anyhow::{Context, Result, bail};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

pub struct Bucket {
    http: reqwest::Client,
    base: String,
    name: String,
    emulated: bool,
    token: Mutex<Option<(String, Instant)>>,
}

pub enum Put {
    Stored(i64),
    /// The object changed since `generation`: someone else wrote it.
    Conflict,
}

impl Bucket {
    pub fn new(http: reqwest::Client, name: String, emulator: Option<String>) -> Self {
        let emulated = emulator.is_some();
        let base = emulator
            .unwrap_or_else(|| "https://storage.googleapis.com".into())
            .trim_end_matches('/')
            .to_owned();
        Self {
            http,
            base,
            name,
            emulated,
            token: Mutex::new(None),
        }
    }

    /// The object and its generation, or None when there is none.
    pub async fn get(&self, path: &str) -> Result<Option<(Vec<u8>, i64)>> {
        let url = format!(
            "{}/storage/v1/b/{}/o/{}?alt=media",
            self.base,
            self.name,
            encode(path)
        );
        let resp = self.auth(self.http.get(url)).await?.send().await?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let resp = resp.error_for_status()?;
        let generation = resp
            .headers()
            .get("x-goog-generation")
            .and_then(|v| v.to_str().ok()?.parse().ok())
            .context("object has no generation")?;
        Ok(Some((resp.bytes().await?.to_vec(), generation)))
    }

    /// Writes the object only if its generation is still `generation` (0: only if absent).
    pub async fn put(
        &self,
        path: &str,
        body: Vec<u8>,
        metadata: serde_json::Value,
        generation: i64,
    ) -> Result<Put> {
        let boundary = "xyne-audio-pool-boundary";
        let meta = serde_json::json!({ "name": path, "contentType": "application/octet-stream", "metadata": metadata });
        let mut multipart = format!("--{boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{boundary}\r\ncontent-type: application/octet-stream\r\n\r\n").into_bytes();
        multipart.extend(body);
        multipart.extend(format!("\r\n--{boundary}--\r\n").into_bytes());
        let url = format!(
            "{}/upload/storage/v1/b/{}/o?uploadType=multipart&ifGenerationMatch={generation}",
            self.base, self.name
        );
        let req = self
            .http
            .post(url)
            .header(
                "content-type",
                format!("multipart/related; boundary={boundary}"),
            )
            .body(multipart);
        let resp = self.auth(req).await?.send().await?;
        if resp.status() == reqwest::StatusCode::PRECONDITION_FAILED {
            return Ok(Put::Conflict);
        }
        let stored: serde_json::Value = resp.error_for_status()?.json().await?;
        let generation = stored["generation"]
            .as_str()
            .and_then(|g| g.parse().ok())
            .or_else(|| stored["generation"].as_i64());
        Ok(Put::Stored(
            generation.context("stored object has no generation")?,
        ))
    }

    async fn auth(&self, req: reqwest::RequestBuilder) -> Result<reqwest::RequestBuilder> {
        if self.emulated {
            return Ok(req);
        }
        let mut cached = self.token.lock().await;
        if cached
            .as_ref()
            .is_none_or(|(_, until)| Instant::now() >= *until)
        {
            let resp: serde_json::Value = self
                .http
                .get("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token")
                .header("Metadata-Flavor", "Google")
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let Some(token) = resp["access_token"].as_str() else {
                bail!("metadata server returned no token")
            };
            let ttl = resp["expires_in"]
                .as_u64()
                .unwrap_or(300)
                .saturating_sub(60);
            *cached = Some((token.to_owned(), Instant::now() + Duration::from_secs(ttl)));
        }
        Ok(req.bearer_auth(&cached.as_ref().unwrap().0))
    }
}

/// Percent-encodes an object name for a URL path segment.
fn encode(path: &str) -> String {
    path.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}
