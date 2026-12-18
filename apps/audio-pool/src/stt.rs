//! Speech to text through the egress gateway, the only service that may reach a vendor. The
//! session's `sttTarget` holds the vendor's URL and config, sealed for the gateway; each utterance goes
//! beside it, encrypted for the gateway, and the text comes back encrypted for the pool.

use crate::crypto::{Transit, b64, open, seal, unb64};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::time::Duration;

pub struct Gateway {
    pub http: reqwest::Client,
    pub url: String,
    pub point: Vec<u8>,
}

impl Gateway {
    /// The text of one 16 kHz mono utterance ("" for none); `hints` (the call's speaker names)
    /// are boosted in recognition.
    pub async fn transcribe(
        &self,
        transit: &Transit,
        target: &str,
        call_id: &str,
        pcm: &[i16],
        hints: &[String],
    ) -> Result<String> {
        let key = transit.gateway_key(&self.point)?;
        let aad = format!("stt/v1|{call_id}");
        let utterance = json!({ "audio": b64(&wav(pcm)), "hints": hints }).to_string();
        let body = json!({ "sealed": target, "utterance": b64(&seal(&key, utterance.as_bytes(), aad.as_bytes())) });
        for attempt in 1.. {
            match self.deliver(&body).await {
                Ok(text) => {
                    let text = open(&key, &unb64(&text)?, aad.as_bytes())?;
                    return Ok(String::from_utf8(text)?.trim().to_owned());
                }
                Err(e) if attempt == 3 => return Err(e),
                Err(_) => tokio::time::sleep(Duration::from_millis(500 * attempt)).await,
            }
        }
        unreachable!("the last attempt returns")
    }

    async fn deliver(&self, body: &Value) -> Result<String> {
        let request = self.http.post(format!("{}/deliver", self.url)).json(body);
        let resp = request.timeout(Duration::from_secs(70)).send().await?;
        if !resp.status().is_success() {
            bail!("gateway answered {}", resp.status());
        }
        let answer: Value = resp.json().await?;
        let text = answer["body"].as_str();
        Ok(text
            .with_context(|| format!("the vendor answered {}", answer["status"]))?
            .to_owned())
    }
}

fn wav(pcm: &[i16]) -> Vec<u8> {
    let data = (pcm.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend(b"RIFF");
    out.extend((36 + data).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes()); // PCM
    out.extend(1u16.to_le_bytes()); // mono
    out.extend(16_000u32.to_le_bytes());
    out.extend(32_000u32.to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(data.to_le_bytes());
    pcm.iter().for_each(|s| out.extend(s.to_le_bytes()));
    out
}
