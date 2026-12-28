# transformer

Runs `@xyne/transform` on plaintext the encryption service (enc-rust) just decrypted: facts
(`POST /extract-batch`), composed values (`POST /compose-batch`) and file transforms (`POST
/transform-file`: `x-transform` names the transform; the body is its inputs frame (4-byte big-endian length + JSON) followed by the file's plaintext, streamed). It also extracts a decrypted
file's text chunks for indexing (`POST /extract-file`: the bytes as the body, `x-file-name` (base64),
`x-mime-type`, `x-extract-profile: text` for plain-text chunking) with `@xyne/file-extract`: PDF text,
Word, PowerPoint, spreadsheets and plain text only, no OCR (Docling, Gemini) or legacy Office
conversion. No database, no outbound calls, never logs request text. Only enc-rust calls it. The backend never serves these routes;
with client encryption off it runs `@xyne/transform` in-process instead.

Env: `TRANSFORMER_S2S_KEY` (required, `x-s2s-key`), `TRANSFORMER_PORT` (default 3014), `FILE_JSON_LIMIT_MB` (default 64, at least 10: the `/compose-batch` body limit, so a mail can carry a 25 MB attachment as base64, and the `/transform-file` inputs limit; every other JSON route stays at 10 MB).
In the cluster the key is never plain env: like the backend, set `SECRETS_KMS_KEY_NAME` and mount
`TRANSFORMER_S2S_KEY` as Cloud KMS ciphertext (base64) at `/etc/secrets/kms/TRANSFORMER_S2S_KEY`;
it is decrypted once at startup (`src/kmsSecrets.ts`), and startup fails if it is missing or does not decrypt.
Image: `xyne-transformer` (`make push-transformer`; Jenkins `BUILD_TRANSFORMER`, off by default).

## Deploy checklist

1. Jenkins: tick `BUILD_TRANSFORMER`, push `xyne-transformer:<commit>`.
2. Deploy it (one Deployment + Service, no ingress): `SECRETS_KMS_KEY_NAME=<its KMS key>`, Secret volume at
   `/etc/secrets/kms` with `TRANSFORMER_S2S_KEY` = KMS ciphertext; the service account may decrypt with that key.
3. enc-rust: `EXTRACTOR_*` env is renamed:
   - `TRANSFORMER_URL=http://<transformer-service>:3014` (was `EXTRACTOR_URL=<backend>/api/internal/content`)
   - `TRANSFORMER_S2S_KEY=<same secret>` (was `EXTRACTOR_S2S_KEY`)
   - `TRANSFORMER_ALLOW_REMOTE=true` (was `EXTRACTOR_ALLOW_REMOTE`)
   - `TRANSFORMER_TIMEOUT_MS` (was `EXTRACTOR_TIMEOUT_MS`, optional)
4. Order: transformer up → enc-rust with the new env → backend (it no longer has `/api/internal/content/*`).
5. Manifest: rules `internal.contentExtractBatch` / `internal.contentComposeBatch` are gone (new manifest version).
