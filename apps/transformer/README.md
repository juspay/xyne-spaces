# transformer

Runs `@xyne/transform` on plaintext the encryption service (enc-rust) just decrypted: facts
(`POST /extract-batch`) and composed values (`POST /compose-batch`). It also extracts a decrypted
file's text chunks for indexing (`POST /extract-file`: the bytes as the body, `x-file-name` (base64),
`x-mime-type`, `x-extract-profile: text` for plain-text chunking) with `@xyne/file-extract`: PDF text,
Word, PowerPoint, spreadsheets and plain text only, no OCR (Docling, Gemini) or legacy Office
conversion. No database, no outbound calls, never logs request text. Only enc-rust calls it. The backend never serves these routes;
with client encryption off it runs `@xyne/transform` in-process instead.

Env: `TRANSFORMER_S2S_KEY` (required, `x-s2s-key`), `TRANSFORMER_PORT` (default 3014).
In the cluster the key is never plain env: like the backend, set `SECRETS_KMS_KEY_NAME` and mount
`TRANSFORMER_S2S_KEY` as Cloud KMS ciphertext (base64) at `/etc/secrets/kms/TRANSFORMER_S2S_KEY`;
it is decrypted once at startup (`src/kmsSecrets.ts`), and startup fails if it is missing or does not decrypt.

## Transit sealing (`src/transit.ts`)

The encryption service reaches this one by URL, and a URL is not an identity: whoever answers at
`TRANSFORMER_URL` receives the plaintext. So off the loopback the plaintext arrives **sealed to this
service's own key**, which only this service holds.

Static ECDH between our versioned P-256 key pairs and enc's pinned public keys, both sides deriving
the same AES-256-GCM key with `HKDF-SHA256(shared secret, salt = transformerPoint || encPoint,
info = "transformer/v1")` - the same scheme and the same code path as enc-rust's `src/transit_keys.rs`,
whose `transformer_seal_matches_the_transformer_vector` test pins the same vector as `src/transit.test.ts`.
**Change one half and both tests must change**, or extraction silently stops being sealed.

- `TRANSFORMER_TRANSIT_KEYS`: our key pairs, `<version>:<64 hex>` comma separated, highest version
  current. A **KMS secret** like `TRANSFORMER_S2S_KEY`: mount it as Cloud KMS ciphertext at
  `/etc/secrets/kms/TRANSFORMER_TRANSIT_KEYS`. Optional, so the image rolls out before the key does.
- `TRANSFORMER_TRANSIT_PEER_KEYS`: enc's pinned public keys, `<version>:<base64 uncompressed P-256
  point>`. Public data, so plain env. Both variables must be set together or startup fails.
- `TRANSFORMER_REQUIRE_TRANSIT=true`: refuse any request that is not sealed. Set it once enc is
  sealing, so the plaintext protocol cannot come back by a config slip.

A sealed request sends `x-transit-key: <enc version>.<transformer version>` and an
`application/octet-stream` body of `iv || ciphertext || tag`; the 200 goes back sealed under the same
key. `/extract-batch` and `/compose-batch` seal their JSON as-is. `/extract-file` frames the file's
name and type **inside** the envelope (`<4-byte big-endian meta length><meta JSON><file bytes>`)
rather than sending them as `x-file-name` / `x-mime-type`: they are the file's own data. Error
answers stay plain JSON whatever the request - enc reads their `message` and `index` to tell a 400
from a 502, and none of them carries the request's text.
Image: `xyne-transformer` (`make push-transformer`; Jenkins `BUILD_TRANSFORMER`, off by default).

## Deploy checklist

1. Jenkins: tick `BUILD_TRANSFORMER`, push `xyne-transformer:<commit>`.
2. Deploy it (one Deployment + Service, no ingress): `SECRETS_KMS_KEY_NAME=<its KMS key>`, Secret volume at
   `/etc/secrets/kms` with `TRANSFORMER_S2S_KEY` = KMS ciphertext; the service account may decrypt with that key.
   For sealing, add `TRANSFORMER_TRANSIT_KEYS` to that volume (KMS ciphertext of `<version>:<64 hex>`) and set
   `TRANSFORMER_TRANSIT_PEER_KEYS` to enc's public keys. Leave `TRANSFORMER_REQUIRE_TRANSIT` off for now:
   this step answers both sealed and plaintext calls, so enc can be switched over without a gap.
3. enc-rust: `EXTRACTOR_*` env is renamed:
   - `TRANSFORMER_URL=http://<transformer-service>:3014` (was `EXTRACTOR_URL=<backend>/api/internal/content`)
   - `TRANSFORMER_S2S_KEY=<same secret>` (was `EXTRACTOR_S2S_KEY`)
   - `TRANSFORMER_ALLOW_REMOTE=true` (was `EXTRACTOR_ALLOW_REMOTE`)
   - `TRANSFORMER_TIMEOUT_MS` (was `EXTRACTOR_TIMEOUT_MS`, optional)
4. Order: transformer up → enc-rust with the new env → backend (it no longer has `/api/internal/content/*`).
   Sealing rolls out in the same order: transformer with its transit keys (accepting both) → enc-rust with
   `PROXY_TRANSFORMER_CLIENT_KEYS` (now sealing) → transformer again with `TRANSFORMER_REQUIRE_TRANSIT=true`.
   Going the other way - enc sealing before the transformer holds the key - every call 400s.
5. Manifest: rules `internal.contentExtractBatch` / `internal.contentComposeBatch` are gone (new manifest version).
