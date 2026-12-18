//! The backend's transcription-agent routes the pool uses: the call session (its keys) and
//! transcript-ready. The receiver names the LiveKit dispatch; the session is bound to it.

use crate::crypto::{Transit, unb64};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::time::Duration;

pub struct Backend {
    pub http: reqwest::Client,
    pub url: String,
    pub api_key: String,
}

pub struct CallKeys {
    /// The LiveKit shared key, or None for a call without end-to-end encryption.
    pub call_key: Option<String>,
    pub grant: String,
    pub wrapped_key: String,
    pub grant_version: u32,
    /// The speech-to-text vendor's URL and config, sealed for the gateway.
    pub stt_target: String,
}

impl Backend {
    /// The call's keys, opened. Every pool pod presents the same public key, so a call that moves
    /// to another pod gets its session again.
    pub async fn call_keys(
        &self,
        transit: &Transit,
        call_id: &str,
        dispatch_id: &str,
    ) -> Result<CallKeys> {
        let body = json!({ "dispatchId": dispatch_id, "publicKey": transit.agent_public_key(), "transitKeyVersion": transit.version, "keyRole": "audio" });
        let session = self.post(&format!("{call_id}/session"), body, 4).await?;
        let call_key = match (&session["encryptedKey"], &session["sealedKey"]) {
            _ if session["encrypted"] != true => None,
            (Value::String(encrypted), _) => Some(transit.open_call_key(call_id, encrypted)?),
            (_, sealed @ Value::Object(_)) => Some(transit.unseal_call_key(call_id, sealed)?),
            _ => bail!("the session has no call key"),
        };
        let t = &session["transcriptKey"];
        Ok(CallKeys {
            call_key,
            grant: t["grant"]
                .as_str()
                .context("the session has no transcript key: transcript sealing must be on")?
                .to_owned(),
            // Base64 only for the trip (the backend's answer step would refuse storage ciphertext).
            wrapped_key: String::from_utf8(unb64(
                t["wrappedKeyBase64"].as_str().context("no wrapped key")?,
            )?)?,
            stt_target: session["sttTarget"]
                .as_str()
                .context("no sttTarget")?
                .to_owned(),
            grant_version: t["keyVersion"].as_u64().context("no grant key version")? as u32,
        })
    }

    pub async fn transcript_ready(&self, call_id: &str, report: Value) -> Result<()> {
        self.post(&format!("{call_id}/transcript-ready"), report, 5)
            .await
            .map(drop)
    }

    /// Retries what may pass later (5xx, network, and 403 while the dispatch record lands).
    async fn post(&self, route: &str, body: Value, attempts: u32) -> Result<Value> {
        let url = format!("{}/internal/transcription-agent/{route}", self.url);
        for attempt in 1..=attempts {
            let last = attempt == attempts;
            match self
                .http
                .post(&url)
                .header("x-api-key", &self.api_key)
                .json(&body)
                .timeout(Duration::from_secs(15))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => return Ok(r.json().await?),
                Ok(r)
                    if last
                        || (r.status().is_client_error()
                            && r.status() != reqwest::StatusCode::FORBIDDEN) =>
                {
                    bail!("{route}: backend answered {}", r.status())
                }
                Err(e) if last => return Err(e.into()),
                _ => tokio::time::sleep(Duration::from_secs(1 << attempt)).await,
            }
        }
        unreachable!("the last attempt returns")
    }
}
