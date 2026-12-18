//! The pool's own keys and the call's: opening what the encryption service encrypted to the pool,
//! LiveKit's frame and data-packet encryption, and the sealed hop to the egress gateway.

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

/// A P-256 key pair pinned at the encryption service (role `audio`) and at the gateway.
pub struct Transit {
    pub version: u32,
    secret: SecretKey,
    point: Vec<u8>,
    servers: HashMap<u32, Vec<u8>>,
}

impl Transit {
    /// `client` is `<version>:<64 hex scalar>`; `servers` is `<version>:<base64 point>,...`.
    pub fn parse(client: &str, servers: &str) -> Result<Self> {
        let (version, hex) = client
            .trim()
            .split_once(':')
            .context("client key must be <version>:<hex scalar>")?;
        let scalar = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(hex.get(i..i + 2).unwrap_or("x"), 16))
            .collect::<Result<Vec<_>, _>>()?;
        let secret = SecretKey::from_slice(&scalar).context("client key is not a P-256 scalar")?;
        let point = secret
            .public_key()
            .to_encoded_point(false)
            .as_bytes()
            .to_vec();
        let mut pinned = HashMap::new();
        for entry in servers.split(',').map(str::trim).filter(|e| !e.is_empty()) {
            let (v, b64) = entry
                .split_once(':')
                .context("server keys must be <version>:<base64 point>")?;
            pinned.insert(v.parse()?, point_bytes(b64)?);
        }
        Ok(Self {
            version: version.parse()?,
            secret,
            point,
            servers: pinned,
        })
    }

    pub fn scalar(&self) -> [u8; 32] {
        self.secret.to_bytes().into()
    }

    pub fn server_point(&self, version: u32) -> Result<&[u8]> {
        self.servers
            .get(&version)
            .map(Vec::as_slice)
            .ok_or_else(|| anyhow!("server key {version} is not pinned"))
    }

    /// HKDF-SHA256(ECDH(self, peer), salt = self point ‖ peer point, info): the transit scheme
    /// (encryption-rust `transit_keys.rs`), with this pool as the client.
    pub fn derive(&self, peer: &[u8], info: &[u8]) -> Result<[u8; 32]> {
        self.agree(peer, &[&self.point, peer], info)
    }

    /// The key shared with the egress gateway: the same scheme, with the gateway as the client.
    pub fn gateway_key(&self, gateway: &[u8]) -> Result<[u8; 32]> {
        self.agree(gateway, &[gateway, &self.point], b"transit/v1")
    }

    fn agree(&self, peer: &[u8], salt: &[&[u8]; 2], info: &[u8]) -> Result<[u8; 32]> {
        let shared = p256::ecdh::diffie_hellman(
            self.secret.to_nonzero_scalar(),
            PublicKey::from_sec1_bytes(peer)?.as_affine(),
        );
        let mut key = [0u8; 32];
        Hkdf::<Sha256>::new(Some(&salt.concat()), shared.raw_secret_bytes())
            .expand(info, &mut key)
            .map_err(|_| anyhow!("hkdf"))?;
        Ok(key)
    }

    /// The call key in the service's `ENC:v1|tk-<version>|base64(iv ‖ ct ‖ tag)` of
    /// `{"callId","key"}`, refused for any other call.
    pub fn open_call_key(&self, call_id: &str, value: &str) -> Result<String> {
        let rest = value
            .strip_prefix("ENC:v1|tk-")
            .context("call key is not transit ciphertext")?;
        let (version, data) = rest.split_once('|').context("malformed transit field")?;
        let key = self.derive(self.server_point(version.parse()?)?, b"transit/v1")?;
        let plain = open(&key, &B64.decode(data)?, b"")?;
        let payload: serde_json::Value = serde_json::from_slice(&plain)?;
        ensure!(payload["callId"] == call_id, "call key is for another call");
        payload["key"]
            .as_str()
            .filter(|k| !k.is_empty())
            .map(str::to_owned)
            .context("call key payload has no key")
    }

    /// The X25519 secret the pool presents to the backend's session route, the same on every pod
    /// (a dispatch stays bound to the first public key that claims it).
    fn agent_secret(&self) -> x25519_dalek::StaticSecret {
        let mut secret = [0u8; 32];
        Hkdf::<Sha256>::new(None, &self.scalar())
            .expand(b"audio-pool/session-x25519/v1", &mut secret)
            .expect("hkdf");
        secret.into()
    }

    pub fn agent_public_key(&self) -> String {
        B64.encode(x25519_dalek::PublicKey::from(&self.agent_secret()).as_bytes())
    }

    /// A derived call key the backend sealed to `agent_public_key` (callEncryptionService
    /// `sealKeyForAgent`): X25519 → HKDF "xyne-agent-call-key:v1" → AES-256-GCM, AAD the call id.
    pub fn unseal_call_key(&self, call_id: &str, sealed: &serde_json::Value) -> Result<String> {
        let field = |name: &str| {
            sealed[name]
                .as_str()
                .with_context(|| format!("sealedKey has no {name}"))
                .and_then(|v| Ok(B64.decode(v)?))
        };
        let ephemeral: [u8; 32] = field("ephemeralPublicKey")?
            .try_into()
            .map_err(|_| anyhow!("ephemeral key is not 32 bytes"))?;
        let shared = self.agent_secret().diffie_hellman(&ephemeral.into());
        let mut key = [0u8; 32];
        Hkdf::<Sha256>::new(None, shared.as_bytes())
            .expand(b"xyne-agent-call-key:v1", &mut key)
            .expect("hkdf");
        let sealed = [field("nonce")?, field("ciphertext")?].concat();
        Ok(String::from_utf8(open(&key, &sealed, call_id.as_bytes())?)?)
    }
}

fn point_bytes(b64: &str) -> Result<Vec<u8>> {
    let point = B64.decode(b64.trim())?;
    PublicKey::from_sec1_bytes(&point).context("not a P-256 point")?;
    Ok(point)
}

pub fn public_point(b64: &str) -> Result<Vec<u8>> {
    point_bytes(b64)
}

/// AES-256-GCM `iv ‖ ct ‖ tag` under `key` with `aad`.
pub fn seal(key: &[u8; 32], plain: &[u8], aad: &[u8]) -> Vec<u8> {
    let iv = Aes256Gcm::generate_nonce(&mut OsRng);
    let ct = Aes256Gcm::new(key.into())
        .encrypt(&iv, Payload { msg: plain, aad })
        .expect("aes-gcm seal");
    [&iv[..], &ct].concat()
}

pub fn open(key: &[u8; 32], sealed: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    ensure!(sealed.len() >= IV + TAG, "ciphertext too short");
    Aes256Gcm::new(key.into())
        .decrypt(
            &nonce(&sealed[..IV]),
            Payload {
                msg: &sealed[IV..],
                aad,
            },
        )
        .map_err(|_| anyhow!("does not authenticate"))
}

/// LiveKit's frame key for a shared key string, as every client derives it:
/// PBKDF2-HMAC-SHA256(key, "LKFrameEncryptionKey", 100 000) → AES-128-GCM.
pub fn frame_cipher(call_key: &str) -> Aes128Gcm {
    let mut key = [0u8; 16];
    pbkdf2::pbkdf2_hmac::<Sha256>(
        call_key.as_bytes(),
        b"LKFrameEncryptionKey",
        100_000,
        &mut key,
    );
    Aes128Gcm::new(&key.into())
}

/// One E2EE audio frame: `TOC ‖ AES-GCM(ct ‖ tag) ‖ iv ‖ ivLength ‖ keyIndex`, with the TOC
/// byte as AAD; without a cipher (a call without E2EE), the frame as it is. `None` for what
/// carries no speech: an empty frame or one the server injected (it ends with the room's SIF
/// trailer and is not encrypted).
pub fn decrypt_frame(
    cipher: Option<&Aes128Gcm>,
    frame: &[u8],
    sif_trailer: &[u8],
) -> Option<Result<Vec<u8>>> {
    if frame.is_empty() || (!sif_trailer.is_empty() && frame.ends_with(sif_trailer)) {
        return None;
    }
    let Some(cipher) = cipher else {
        return Some(Ok(frame.to_vec()));
    };
    Some((|| {
        let n = frame.len();
        ensure!(
            n >= 1 + TAG + IV + 2 && frame[n - 2] as usize == IV,
            "not an encrypted frame"
        );
        let iv = &frame[n - 2 - IV..n - 2];
        let plain = cipher
            .decrypt(
                &nonce(iv),
                Payload {
                    msg: &frame[1..n - 2 - IV],
                    aad: &frame[..1],
                },
            )
            .map_err(|_| anyhow!("frame does not authenticate"))?;
        Ok([&frame[..1], plain.as_slice()].concat())
    })())
}

/// An encrypted data packet for everyone in the room: `EncryptedPacketPayload { user: UserPacket
/// { payload, topic } }` under the frame key, no AAD, as LiveKit's DataCryptor. Returns (iv, value).
pub fn encrypt_data(cipher: &Aes128Gcm, topic: &str, payload: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let mut user = Vec::new();
    field(&mut user, 2, payload);
    field(&mut user, 4, topic.as_bytes());
    let mut wrapper = Vec::new();
    field(&mut wrapper, 1, &user);
    let iv = Aes128Gcm::generate_nonce(&mut OsRng);
    (
        iv.to_vec(),
        cipher
            .encrypt(&iv, wrapper.as_slice())
            .expect("aes-gcm seal"),
    )
}

/// A protobuf length-delimited field.
fn field(out: &mut Vec<u8>, number: u32, bytes: &[u8]) {
    varint(out, (number << 3 | 2) as u64);
    varint(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

pub fn b64(bytes: &[u8]) -> String {
    B64.encode(bytes)
}

pub fn unb64(s: &str) -> Result<Vec<u8>> {
    B64.decode(s).map_err(Into::into)
}

fn nonce(iv: &[u8]) -> Nonce<aes_gcm::aead::consts::U12> {
    Nonce::from(<[u8; IV]>::try_from(iv).expect("12-byte iv"))
}

#[cfg(test)]
mod tests;
