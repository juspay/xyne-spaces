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
        let shared = p256::ecdh::diffie_hellman(
            self.secret.to_nonzero_scalar(),
            PublicKey::from_sec1_bytes(peer)?.as_affine(),
        );
        let salt = [self.point.as_slice(), peer].concat();
        let mut key = [0u8; 32];
        Hkdf::<Sha256>::new(Some(&salt), shared.raw_secret_bytes())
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
mod tests {
    use super::*;

    fn keypair() -> (String, String) {
        let secret = SecretKey::random(&mut OsRng);
        let hex: String = secret
            .to_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        (
            hex,
            B64.encode(secret.public_key().to_encoded_point(false).as_bytes()),
        )
    }

    #[test]
    fn both_sides_derive_the_same_key() {
        let (a_hex, a_pub) = keypair();
        let (b_hex, b_pub) = keypair();
        let a = Transit::parse(&format!("1:{a_hex}"), &format!("1:{b_pub}")).unwrap();
        let b = Transit::parse(&format!("1:{b_hex}"), &format!("1:{a_pub}")).unwrap();
        // The salt is client ‖ server, so only the same role order agrees.
        let from_a = a.derive(a.server_point(1).unwrap(), b"x").unwrap();
        let mut salt = B64.decode(&a_pub).unwrap();
        salt.extend(B64.decode(&b_pub).unwrap());
        let shared = p256::ecdh::diffie_hellman(
            b.secret.to_nonzero_scalar(),
            PublicKey::from_sec1_bytes(&B64.decode(&a_pub).unwrap())
                .unwrap()
                .as_affine(),
        );
        let mut from_b = [0u8; 32];
        Hkdf::<Sha256>::new(Some(&salt), shared.raw_secret_bytes())
            .expand(b"x", &mut from_b)
            .unwrap();
        assert_eq!(from_a, from_b);
    }

    #[test]
    fn opens_a_call_key_only_for_its_call() {
        let (client_hex, _) = keypair();
        let (_, server_pub) = keypair();
        let pool = Transit::parse(&format!("3:{client_hex}"), &format!("7:{server_pub}")).unwrap();
        let key = pool
            .derive(pool.server_point(7).unwrap(), b"transit/v1")
            .unwrap();
        let value = format!(
            "ENC:v1|tk-7|{}",
            B64.encode(seal(&key, br#"{"callId":"room-1","key":"k3y"}"#, b""))
        );
        assert_eq!(pool.open_call_key("room-1", &value).unwrap(), "k3y");
        assert!(pool.open_call_key("room-2", &value).is_err());
    }

    /// A sealedKey made as the backend's sealKeyForAgent makes it (node:crypto), for the pool's key.
    #[test]
    fn unseals_a_derived_call_key() {
        let (hex, server) = keypair();
        let pool = Transit::parse(&format!("1:{hex}"), &format!("1:{server}")).unwrap();
        let script = r#"
            const c = require('crypto');
            const [pub, room] = process.argv.slice(1);
            const eph = c.generateKeyPairSync('x25519');
            const peer = c.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(pub, 'base64').toString('base64url') }, format: 'jwk' });
            const wrap = Buffer.from(c.hkdfSync('sha256', c.diffieHellman({ privateKey: eph.privateKey, publicKey: peer }), Buffer.alloc(0), Buffer.from('xyne-agent-call-key:v1'), 32));
            const nonce = c.randomBytes(12);
            const ci = c.createCipheriv('aes-256-gcm', wrap, nonce); ci.setAAD(Buffer.from(room));
            const ct = Buffer.concat([ci.update('derived-key', 'utf8'), ci.final(), ci.getAuthTag()]);
            console.log(JSON.stringify({ ephemeralPublicKey: Buffer.from(eph.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64'), nonce: nonce.toString('base64'), ciphertext: ct.toString('base64') }));
        "#;
        let Ok(out) = std::process::Command::new("node")
            .args(["-e", script, &pool.agent_public_key(), "room-1"])
            .output()
        else {
            return;
        };
        let sealed: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(
            pool.unseal_call_key("room-1", &sealed).unwrap(),
            "derived-key"
        );
        assert!(pool.unseal_call_key("room-2", &sealed).is_err());
    }

    #[test]
    fn decrypts_a_livekit_frame_and_skips_injected_ones() {
        let cipher = frame_cipher("shared-key");
        let opus = [0x78u8, 1, 2, 3, 4];
        let iv = [9u8; 12];
        let ct = cipher
            .encrypt(
                &nonce(&iv),
                Payload {
                    msg: &opus[1..],
                    aad: &opus[..1],
                },
            )
            .unwrap();
        let frame = [&opus[..1], &ct, &iv, &[12, 0]].concat();
        assert_eq!(
            decrypt_frame(Some(&cipher), &frame, b"SIF")
                .unwrap()
                .unwrap(),
            opus
        );
        assert!(decrypt_frame(Some(&cipher), b"\xf8\xff\xfeSIF", b"SIF").is_none());
        assert!(decrypt_frame(Some(&cipher), b"", b"SIF").is_none());
        assert!(
            decrypt_frame(Some(&frame_cipher("other")), &frame, b"SIF")
                .unwrap()
                .is_err()
        );
        assert_eq!(decrypt_frame(None, &opus, b"SIF").unwrap().unwrap(), opus);
    }

    #[test]
    fn data_packets_are_livekit_encrypted_packet_payloads() {
        let cipher = frame_cipher("k");
        let (iv, value) = encrypt_data(&cipher, "transcriptions", b"{}");
        let plain = cipher.decrypt(&nonce(&iv), value.as_slice()).unwrap();
        // field 1 (user) ⊃ field 2 (payload "{}") + field 4 (topic)
        assert_eq!(
            plain,
            [
                &[0x0a, 20, 0x12, 2][..],
                b"{}",
                &[0x22, 14],
                b"transcriptions"
            ]
            .concat()
        );
    }
}
