//! The service's own key and the call's: opening the call key the encryption service encrypted to
//! this service, LiveKit's frame encryption, and the sealed hop to the egress gateway. For Xyne
//! Colleague also its voice key K, which only this service and the gateway hold.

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
        let gateway = unb64(gateway.trim().rsplit(':').next().unwrap_or_default())?;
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

    /// Xyne Colleague's voice key: the encryption service's `<version>.base64(iv ‖ ct ‖ tag)` of
    /// `{exp, callId, streamId, key}` under the `voice-key/v1` sibling of the transit key, refused
    /// for any other call or once expired.
    pub fn open_voice_key(&self, call_id: &str, value: &str, now_ms: u64) -> Result<VoiceKey> {
        let (version, data) = value
            .split_once('.')
            .context("the voice key is malformed")?;
        let server = self
            .servers
            .get(&version.parse()?)
            .with_context(|| format!("server key {version} is not pinned"))?;
        let key = self.derive(server, &[&self.point(), server], b"voice-key/v1")?;
        let plain = open(&key, &unb64(data)?, b"").context("the voice key does not open")?;
        let payload: serde_json::Value = serde_json::from_slice(&plain)?;
        ensure!(
            payload["callId"] == call_id,
            "the voice key is for another call"
        );
        let exp = payload["exp"]
            .as_u64()
            .context("the voice key has no expiry")?;
        ensure!(exp > now_ms, "the voice key has expired");
        let stream_id = payload["streamId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .context("the voice key has no stream")?;
        let k = unb64(payload["key"].as_str().context("the voice key is empty")?)?;
        ensure!(k.len() == 32, "the voice key is not 32 bytes");
        Ok(VoiceKey::new(call_id, stream_id, &k).until(exp))
    }

    fn point(&self) -> Vec<u8> {
        let point = self.secret.public_key().to_encoded_point(false);
        point.as_bytes().to_vec()
    }

    /// The transit scheme (encryption service `transit_keys.rs`): HKDF-SHA256 of the ECDH secret,
    /// salted with the client's and the server's points.
    fn agree(&self, peer: &[u8], salt: &[&[u8]; 2]) -> Result<[u8; 32]> {
        self.derive(peer, salt, b"transit/v1")
    }

    /// The same ECDH and salt, for one purpose named by `info`.
    fn derive(&self, peer: &[u8], salt: &[&[u8]; 2], info: &[u8]) -> Result<[u8; 32]> {
        let shared = p256::ecdh::diffie_hellman(
            self.secret.to_nonzero_scalar(),
            PublicKey::from_sec1_bytes(peer)
                .context("not a P-256 point")?
                .as_affine(),
        );
        let mut key = [0; 32];
        Hkdf::<Sha256>::new(Some(&salt.concat()), shared.raw_secret_bytes())
            .expand(info, &mut key)
            .expect("32 bytes is a valid HKDF length");
        Ok(key)
    }
}

/// What a call's shared key opens.
pub struct CallKey {
    frames: Aes128Gcm,
}

impl CallKey {
    /// LiveKit's frame key, as every client derives it.
    pub fn new(secret: &str) -> Self {
        let salt = b"LKFrameEncryptionKey";
        let frames = pbkdf2::pbkdf2_hmac_array::<Sha256, 16>(secret.as_bytes(), salt, 100_000);
        Self {
            frames: Aes128Gcm::new(&frames.into()),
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

    /// An Opus packet as a LiveKit client sends it: the TOC byte in clear and as AAD, the rest
    /// encrypted, then the IV, its length and key index 0 (the shared key's).
    pub fn seal_frame(&self, opus: &[u8]) -> Vec<u8> {
        let (toc, rest) = opus.split_at(1.min(opus.len()));
        let iv = Aes128Gcm::generate_nonce(&mut OsRng);
        let sealed = self
            .frames
            .encrypt(
                &iv,
                Payload {
                    msg: rest,
                    aad: toc,
                },
            )
            .expect("aes-gcm seal");
        [toc, &sealed, &iv, &[IV as u8, 0]].concat()
    }
}

/// One Ming session's audio keys (HKDF of K, one per direction) and what each chunk is bound to:
/// the gateway's `voice.rs` derives the same.
pub struct VoiceKey {
    pub stream_id: String,
    call_id: String,
    audio_in: [u8; 32],
    audio_out: [u8; 32],
    /// When K stops serving (ms): a socket opened before then is not served after.
    exp: u64,
}

impl VoiceKey {
    pub fn new(call_id: &str, stream_id: &str, k: &[u8]) -> Self {
        let direction = |info: &[u8]| {
            let mut key = [0; 32];
            Hkdf::<Sha256>::new(None, k)
                .expand(info, &mut key)
                .expect("32 bytes is a valid HKDF length");
            key
        };
        Self {
            stream_id: stream_id.into(),
            call_id: call_id.into(),
            audio_in: direction(b"voice-in/v1"),
            audio_out: direction(b"voice-out/v1"),
            exp: u64::MAX,
        }
    }

    /// The same keys, serving only until `exp` (ms).
    pub fn until(self, exp: u64) -> Self {
        Self { exp, ..self }
    }

    pub fn expired(&self, now_ms: u64) -> bool {
        now_ms >= self.exp
    }

    fn aad(&self, info: &str, seq: u64) -> Vec<u8> {
        format!("{info}|{}|{}|{seq}", self.call_id, self.stream_id).into_bytes()
    }

    /// A chunk of the controller's audio for the gateway.
    pub fn seal_in(&self, seq: u64, pcm: &[u8]) -> Vec<u8> {
        seal(&self.audio_in, pcm, &self.aad("voice-in/v1", seq))
    }

    /// A chunk of Ming's audio from the gateway.
    pub fn open_out(&self, seq: u64, sealed: &[u8]) -> Result<Vec<u8>> {
        open(&self.audio_out, sealed, &self.aad("voice-out/v1", seq))
            .context("the reply chunk is not this stream's")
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

fn nonce(iv: &[u8]) -> Nonce<U12> {
    Nonce::from(<[u8; IV]>::try_from(iv).expect("12-byte iv"))
}

/// 96 random bits, hex: names one speech's stream to the egress gateway.
pub fn random_id() -> String {
    let id = Aes256Gcm::generate_nonce(&mut OsRng);
    id.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn b64(bytes: &[u8]) -> String {
    B64.encode(bytes)
}

pub fn unb64(s: &str) -> Result<Vec<u8>> {
    B64.decode(s.trim()).context("not base64")
}

#[cfg(test)]
pub mod tests;
