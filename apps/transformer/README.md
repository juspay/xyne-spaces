# transformer

Runs `@xyne/transform` on plaintext the encryption service (enc-rust) just decrypted: facts
(`POST /extract-batch`) and composed values (`POST /compose-batch`). It also extracts a decrypted
file's text chunks for indexing (`POST /extract-file`: the bytes as the body, `x-file-name` (base64),
`x-mime-type`, `x-extract-profile: text` for plain-text chunking) with `@xyne/file-extract`: PDF text,
Word, PowerPoint, spreadsheets and plain text only, no OCR (Docling, Gemini) or legacy Office
conversion. No database, no outbound calls, never logs request text. Only enc-rust calls it. The backend never serves these routes;
with client encryption off it runs `@xyne/transform` in-process instead.

Env: `TRANSFORMER_PORT` (default 3014). No key: who may call it is the mesh's to decide (an Istio
AuthorizationPolicy allowing only the encryption service's service account, and NetworkPolicies).
Image: `xyne-transformer` (`make push-transformer`; Jenkins `BUILD_TRANSFORMER`, off by default).

## Deploy checklist

1. Jenkins: tick `BUILD_TRANSFORMER`, push `xyne-transformer:<commit>`.
2. Deploy it (one Deployment + Service, no ingress), with an AuthorizationPolicy that allows only the encryption
   service's service account on its three routes.
3. enc-rust: `EXTRACTOR_*` env is renamed:
   - `TRANSFORMER_URL=http://<transformer-service>:3014` (was `EXTRACTOR_URL=<backend>/api/internal/content`)
   - `TRANSFORMER_ALLOW_REMOTE=true` (was `EXTRACTOR_ALLOW_REMOTE`)
   - `TRANSFORMER_TIMEOUT_MS` (was `EXTRACTOR_TIMEOUT_MS`, optional)
4. Order: transformer up → enc-rust with the new env → backend (it no longer has `/api/internal/content/*`).
5. Manifest: rules `internal.contentExtractBatch` / `internal.contentComposeBatch` are gone (new manifest version).
