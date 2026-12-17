//! Speech to text through the egress gateway, the only service that may reach a vendor. Each
//! utterance is sealed to the gateway's pinned key; the text comes back sealed to the pool.

use crate::crypto::{Transit, b64, open, seal, unb64};
use anyhow::{Context, Result, bail};
use serde_json::json;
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
        call_id: &str,
        pcm: &[i16],
        hints: &[String],
    ) -> Result<String> {
        let key = transit.derive(&self.point, b"stt/v1")?;
        let aad = format!("stt/v1|{call_id}");
        let body = json!({
            "callId": call_id,
            "keyVersion": transit.version,
            "sealed": b64(&seal(&key, &serde_json::to_vec(&json!({ "audio": b64(&wav(pcm)), "hints": hints }))?, aad.as_bytes())),
        });
        let mut attempt = 0;
        let resp = loop {
            attempt += 1;
            match self
                .http
                .post(format!("{}/stt", self.url))
                .json(&body)
                .timeout(Duration::from_secs(60))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => break r,
                Ok(r) if r.status().is_client_error() || attempt == 3 => {
                    bail!("gateway answered {}", r.status())
                }
                Err(e) if attempt == 3 => return Err(e.into()),
                _ => tokio::time::sleep(Duration::from_millis(500 * attempt)).await,
            }
        };
        let reply: serde_json::Value = resp.json().await?;
        let plain = open(
            &key,
            &unb64(reply["sealed"].as_str().context("no sealed reply")?)?,
            aad.as_bytes(),
        )?;
        let reply: serde_json::Value = serde_json::from_slice(&plain)?;
        Ok(reply["text"].as_str().unwrap_or_default().trim().to_owned())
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
