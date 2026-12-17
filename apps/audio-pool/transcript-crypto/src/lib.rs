//! Public stub of the transcript crypto: the call storage key grant and the XEF1 container.
//!
//! The real implementation is private (xyne-spaces-private, at this same path) and
//! replaces this one in the private build, as the agent's `xyne_object_crypto` wheel does.
//! This stub opens and seals nothing, and `audio-pool` refuses to start with it.

use std::fmt;

pub const AVAILABLE: bool = false;

#[derive(Debug)]
pub struct Error(pub &'static str);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Error {}

const UNAVAILABLE: Error = Error("transcript-crypto is not available in this build");

/// A call's 32-byte transcript key; only `call_storage_key_from_grant` makes one.
pub struct ObjectKey(());

/// The transcript key in the encryption service's `/transcription/storage-key` grant, opened with
/// this client's P-256 private scalar and the pinned server point of the grant's key version.
pub fn call_storage_key_from_grant(_client_scalar: &[u8; 32], _server_point: &[u8], _grant: &str, _call_id: &str, _wrapped_key: &str) -> Result<ObjectKey, Error> {
    Err(UNAVAILABLE)
}

/// An XEF1 container of `plaintext` under `key`, bound to `key_id`.
pub fn seal_container(_key: &ObjectKey, _key_id: &str, _plaintext: &[u8]) -> Result<Vec<u8>, Error> {
    Err(UNAVAILABLE)
}

/// The plaintext of an XEF1 container sealed under `key` for `key_id`.
pub fn open_container(_key: &ObjectKey, _blob: &[u8], _key_id: &str) -> Result<Vec<u8>, Error> {
    Err(UNAVAILABLE)
}

/// The key id a call's transcript object is bound to.
pub fn transcript_key_id(object_id: &str) -> String {
    format!("transcript:{object_id}")
}
