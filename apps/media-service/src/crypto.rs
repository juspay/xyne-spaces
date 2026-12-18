//! The service's own key and the call's: opening the call key the encryption service encrypted to
//! this service, LiveKit's frame encryption, and the sealed hop to the egress gateway.

use crate::speech::State;
use aes_gcm::aead::consts::U12;
use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use aes_gcm::{Aes128Gcm, Aes256Gcm, Nonce};
use anyhow::{Context, Result, anyhow, ensure};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use hkdf::Hkdf;
use p256::{PublicKey, SecretKey, elliptic_curve::sec1::ToEncodedPoint};
use sha2::Sha256;
use std::collections::HashMap;

const IV: usize = 12;
const TAG: usize = 16;

/// This service's P-256 key, pinned at the encryption service (role `media`), and that service's.
pub struct Transit {
    secret: SecretKey,
    servers: HashMap<u32, Vec<u8>>,
}

impl Transit {
    /// `client` is `<version>:<64 hex scalar>`; `servers` is `<version>:<base64 point>,...`.
    pub fn parse(client: &str, servers: &str) -> Result<Self> {
        let (_, hex) = client
            .trim()
            .split_once(':')
            .context("client key must be <version>:<hex scalar>")?;
        let scalar = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(hex.get(i..i + 2).unwrap_or("x"), 16))
            .collect::<Result<Vec<_>, _>>()?;
        let server = |entry: &str| -> Result<(u32, Vec<u8>)> {
            let (version, point) = entry
                .split_once(':')
                .context("server keys must be <version>:<base64 point>")?;
            Ok((version.parse()?, unb64(point)?))
        };
        Ok(Self {
            secret: SecretKey::from_slice(&scalar).context("client key is not a P-256 scalar")?,
            servers: servers
                .split(',')
                .map(str::trim)
                .filter(|e| !e.is_empty())
                .map(server)
                .collect::<Result<_>>()?,
        })
    }

    /// The key shared with the egress gateway, which is the client of the pair.
    pub fn gateway_key(&self, gateway: &str) -> Result<[u8; 32]> {
        let gateway = unb64(gateway)?;
        self.agree(&gateway, &[&gateway, &self.point()])
    }

    /// The call key in the encryption service's `ENC:v1|tk-<version>|base64(iv ‖ ct ‖ tag)` of
    /// `{"callId","key"}`, refused for any other call.
    pub fn open_call_key(&self, call_id: &str, value: &str) -> Result<CallKey> {
        let (version, data) = value
            .strip_prefix("ENC:v1|tk-")
            .and_then(|rest| rest.split_once('|'))
            .context("the call key is not transit ciphertext")?;
        let server = self
            .servers
            .get(&version.parse()?)
            .with_context(|| format!("server key {version} is not pinned"))?;
        let key = self.agree(server, &[&self.point(), server])?;
        let plain = open(&key, &unb64(data)?, b"").context("the call key does not open")?;
        let payload: serde_json::Value = serde_json::from_slice(&plain)?;
        ensure!(
            payload["callId"] == call_id,
            "the call key is for another call"
        );
        let secret = payload["key"].as_str().context("the call key is empty")?;
        Ok(CallKey::new(secret))
    }

    fn point(&self) -> Vec<u8> {
        let point = self.secret.public_key().to_encoded_point(false);
        point.as_bytes().to_vec()
    }

    /// The transit scheme (encryption service `transit_keys.rs`): HKDF-SHA256 of the ECDH secret,
    /// salted with the client's and the server's points.
    fn agree(&self, peer: &[u8], salt: &[&[u8]; 2]) -> Result<[u8; 32]> {
        let shared = p256::ecdh::diffie_hellman(
            self.secret.to_nonzero_scalar(),
            PublicKey::from_sec1_bytes(peer)
                .context("not a P-256 point")?
                .as_affine(),
        );
        Ok(hkdf(
            Some(&salt.concat()),
            shared.raw_secret_bytes(),
            b"transit/v1",
        ))
    }
}

/// What a call's shared key opens.
pub struct CallKey {
    frames: Aes128Gcm,
    state: [u8; 32],
}

impl CallKey {
    /// LiveKit's frame key, as every client derives it.
    pub fn new(secret: &str) -> Self {
        let salt = b"LKFrameEncryptionKey";
        let frames = pbkdf2::pbkdf2_hmac_array::<Sha256, 16>(secret.as_bytes(), salt, 100_000);
        Self {
            frames: Aes128Gcm::new(&frames.into()),
            state: hkdf(None, secret.as_bytes(), b"media-service/speech-state/v1"),
        }
    }

    /// One E2EE audio frame: `TOC ‖ AES-GCM(ct ‖ tag) ‖ iv ‖ ivLength ‖ keyIndex`, with the TOC
    /// byte as AAD.
    pub fn open_frame(&self, frame: &[u8]) -> Result<Vec<u8>> {
        let n = frame.len();
        ensure!(
            n >= 1 + TAG + IV + 2 && frame[n - 2] as usize == IV,
            "not an encrypted frame"
        );
        let (toc, sealed) = (&frame[..1], &frame[1..n - 2 - IV]);
        let plain = self
            .frames
            .decrypt(
                &nonce(&frame[n - 2 - IV..n - 2]),
                Payload {
                    msg: sealed,
                    aad: toc,
                },
            )
            .map_err(|_| anyhow!("frame does not authenticate"))?;
        Ok([toc, &plain].concat())
    }

    /// The state travels with the caller, who may neither read nor change it.
    pub fn seal_state(&self, state: &State) -> Result<String> {
        Ok(b64(&seal(&self.state, &serde_json::to_vec(state)?, b"")))
    }

    pub fn open_state(&self, sealed: &str) -> Result<State> {
        let plain = open(&self.state, &unb64(sealed)?, b"").context("the state does not open")?;
        Ok(serde_json::from_slice(&plain)?)
    }
}

/// AES-256-GCM `iv ‖ ct ‖ tag` under `key` with `aad`.
pub fn seal(key: &[u8; 32], plain: &[u8], aad: &[u8]) -> Vec<u8> {
    let iv = Aes256Gcm::generate_nonce(&mut OsRng);
    let ct = Aes256Gcm::new(key.into())
        .encrypt(&iv, Payload { msg: plain, aad })
        .expect("aes-gcm seal");
    [&iv[..], &ct].concat()
}

fn open(key: &[u8; 32], sealed: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    ensure!(sealed.len() >= IV + TAG, "ciphertext too short");
    let (iv, msg) = sealed.split_at(IV);
    Aes256Gcm::new(key.into())
        .decrypt(&nonce(iv), Payload { msg, aad })
        .map_err(|_| anyhow!("does not authenticate"))
}

fn hkdf(salt: Option<&[u8]>, secret: &[u8], info: &[u8]) -> [u8; 32] {
    let mut key = [0; 32];
    Hkdf::<Sha256>::new(salt, secret)
        .expand(info, &mut key)
        .expect("32 bytes is a valid HKDF length");
    key
}

fn nonce(iv: &[u8]) -> Nonce<U12> {
    Nonce::from(<[u8; IV]>::try_from(iv).expect("12-byte iv"))
}

pub fn b64(bytes: &[u8]) -> String {
    B64.encode(bytes)
}

pub fn unb64(s: &str) -> Result<Vec<u8>> {
    B64.decode(s.trim()).context("not base64")
}

#[cfg(test)]
pub mod tests;
