//! The service's two secrets. On the cluster each is a file of KMS ciphertext that the pod's own
//! Google identity can decrypt, and its plaintext stays in memory; elsewhere, an environment variable.

use crate::crypto::unb64;
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::time::Duration;

const TOKEN_URL: &str =
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

pub fn read(name: &str) -> Result<String> {
    let Ok(key) = std::env::var("SECRETS_KMS_KEY_NAME") else {
        return crate::env(name);
    };
    let text = std::fs::read_to_string(format!("/etc/secrets/kms/{name}"))
        .with_context(|| format!("{name} is not mounted"))?;
    let ciphertext: String = text.split_whitespace().collect();
    decrypt(&key, &ciphertext).with_context(|| format!("{name} does not decrypt"))
}

fn decrypt(key: &str, ciphertext: &str) -> Result<String> {
    let config = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(10)));
    let http = ureq::Agent::new_with_config(config.build());
    let token: Value = http
        .get(TOKEN_URL)
        .header("Metadata-Flavor", "Google")
        .call()?
        .body_mut()
        .read_json()?;
    let token = token["access_token"].as_str().context("no access token")?;
    let answer: Value = http
        .post(format!("https://cloudkms.googleapis.com/v1/{key}:decrypt"))
        .header("Authorization", format!("Bearer {token}"))
        .send_json(json!({ "ciphertext": ciphertext }))?
        .body_mut()
        .read_json()?;
    let plain = unb64(answer["plaintext"].as_str().context("no plaintext")?)?;
    Ok(String::from_utf8(plain)?.trim().to_string())
}
