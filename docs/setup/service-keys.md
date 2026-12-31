# Service keys

Spaces, claw-auth and the xyne-claw runtime authenticate each other without a shared key.
Each service has its **own** P-256 key pair. It signs a short, single-use assertion per request
(`x-service-assertion`, 60 seconds, bound to the method and path) with its private key, and the
others verify it with its public key. Only y-sweet's access check is not single-use. User identity never comes from a header: it comes from a
Spaces delegation or agent token, or from the run's session token that claw-auth issued.

`XYNE_CLAW_S2S_KEY`, `INTERNAL_S2S_KEY` and `CLAW_S2S_USER_PIN` no longer exist. Remove them from
every environment.

## Generate the four key pairs

One pair per service. Run once per environment; never reuse a pair across environments.

```bash
for svc in spaces claw-auth claw-runtime sandbox-router; do
  openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt -out "${svc}.key"
  openssl ec -in "${svc}.key" -pubout -out "${svc}.pub"
done
```

Env values hold a PEM on one line with `\n` escapes:

```bash
awk '{printf "%s\\n", $0}' spaces.key        # a private key as one line
jq -cn --rawfile k claw-auth.pub '{"claw-1": $k}'   # a public-key map, e.g. CLAW_SERVICE_PUBLIC_KEYS
```

Put each value in its service's secret store, then delete the `*.key` files.

## Which service gets what

| Service | Its own private key | Public keys it holds |
|---|---|---|
| Spaces backend (and worker) | `CLAW_DELEGATION_PRIVATE_KEY` = `spaces.key` (KMS-encrypted in prod), `CLAW_DELEGATION_KEY_ID=spaces-1` | `CLAW_SERVICE_PUBLIC_KEYS` = `{"claw-1": claw-auth.pub}`, `CLAW_RUNTIME_PUBLIC_KEYS` = `{"runtime-1": claw-runtime.pub}`, `CLAW_DATA_PLANE_PUBLIC_KEYS` = `{"data-plane-1": <the data plane's public key>}` |
| claw-auth | `CLAW_SERVICE_PRIVATE_KEY` = `claw-auth.key`, `CLAW_SERVICE_KEY_ID=claw-1` | `SPACES_DELEGATION_PUBLIC_KEYS` = `{"spaces-1": spaces.pub}`, `CLAW_RUNTIME_PUBLIC_KEYS` = `{"runtime-1": claw-runtime.pub}`, `CLAW_DATA_PLANE_PUBLIC_KEYS` as Spaces' |
| xyne-claw runtime | `CLAW_RUNTIME_PRIVATE_KEY` = `claw-runtime.key`, `CLAW_RUNTIME_KEY_ID=runtime-1` | `CLAW_SERVICE_PUBLIC_KEYS` = `{"claw-1": claw-auth.pub}` (and `SPACES_DELEGATION_PUBLIC_KEYS` only if Spaces calls the runtime directly) |
| sandbox router | `SANDBOX_ROUTER_PRIVATE_KEY` = `sandbox-router.key` | `CLAW_RUNTIME_PUBLIC_KEYS` = `{"runtime-1": claw-runtime.pub}`, `CLAW_DATA_PLANE_PUBLIC_KEYS` = `{"data-plane-1": <the data plane's public key>}` |
| claw data plane | its own | `CLAW_SANDBOX_ROUTER_PUBLIC_KEY` = `sandbox-router.pub` (the PEM itself, not a map) |

### Y-Sweet

Y-Sweet and the Spaces backend sign their calls to each other the same way, with two pairs used for
nothing else. Make them (`spaces-ysweet` and `ysweet`) with the commands above; don't reuse Spaces' Claw key:

| Service | Its own private key | Public keys it holds |
|---|---|---|
| Spaces backend (and a worker that writes canvases) | `Y_SWEET_BACKEND_PRIVATE_KEY` = `spaces-ysweet.key` (KMS-encrypted in prod), `Y_SWEET_BACKEND_KEY_ID=spaces-ysweet-1` | `Y_SWEET_SERVICE_PUBLIC_KEYS` = `{"ysweet-1": ysweet.pub}` |
| Y-Sweet | `Y_SWEET_SERVICE_PRIVATE_KEY` = `ysweet.key` (KMS-encrypted in prod), `Y_SWEET_SERVICE_KEY_ID=ysweet-1` | `Y_SWEET_BACKEND_PUBLIC_KEYS` = `{"spaces-ysweet-1": spaces-ysweet.pub}` |

These replace the shared `Y_SWEET_SERVER_TOKEN` and Y-Sweet's `Y_SWEET_AUTH`, which neither side reads
any more: set the keys on both sides, then deploy the backend and Y-Sweet together.

### mTLS certificate service

The mTLS service (xyne-mtls-auth) and the Spaces backend also have two pairs used for nothing else.
Make them (`spaces-mtls` and `mtls`) with the commands above:

| Service | Its own private key | Public keys it holds |
|---|---|---|
| Spaces backend (and every worker with `MTLS_SERVICE_URL`) | `MTLS_SPACES_PRIVATE_KEY` = `spaces-mtls.key` (KMS-encrypted in prod), `MTLS_SPACES_KEY_ID=spaces-mtls-1` | `MTLS_SERVICE_PUBLIC_KEYS` = `{"mtls-1": mtls.pub}` |
| xyne-mtls-auth | `MTLS_SERVICE_PRIVATE_KEY` = `mtls.key` (KMS-encrypted in prod), `MTLS_SERVICE_KEY_ID=mtls-1` | `MTLS_SPACES_PUBLIC_KEYS` = `{"spaces-mtls-1": spaces-mtls.pub}` |

These replace the shared `INTERNAL_SERVICE_SECRET`, which neither side reads any more: set the keys on
both sides, then deploy the backend and xyne-mtls-auth together.

The mTLS enrollment page encrypts the password of an email sign-in, so that only the Spaces backend can
read it. This protects against logs and proxies, not against a compromised xyne-mtls-auth backend, because
that backend supplies the public key. That pair (`mtls-password`) is used for nothing else:

```bash
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out mtls-password.key
openssl pkey -in mtls-password.key -pubout -out mtls-password.pub
awk '{printf "%s\\n", $0}' mtls-password.pub   # the public key as one line
```

| Where | Value |
|---|---|
| Spaces backend | `MTLS_PASSWORD_PRIVATE_KEY` = `mtls-password.key` (KMS-encrypted in prod) |
| xyne-mtls-auth backend | `SPACES_PASSWORD_PUBLIC_KEY` = `mtls-password.pub` (the PEM itself, not a map). The enrollment page gets it from there at each email sign-in. |

To rotate it: append the new private key to `MTLS_PASSWORD_PRIVATE_KEY` and deploy Spaces, set the
new `SPACES_PASSWORD_PUBLIC_KEY` on the xyne-mtls-auth backend and restart it, then remove the old private key.

### Call agent

The call agent signs its requests to the Spaces backend with its own key. Its kid is derived from the public
key:

```bash
openssl pkey -pubin -in call-agent.pub -outform DER | tail -c 65 | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '='
```

| Service | Its own private key | Public keys it holds |
|---|---|---|
| call agent | `CALL_AGENT_PRIVATE_KEY` = `call-agent.key` (KMS-encrypted in prod) | |
| Spaces backend | | `CALL_AGENT_PUBLIC_KEYS` = `{"<kid>": call-agent.pub}` |

These replace the shared `TRANSCRIPTION_AGENT_API_KEY`, which neither side reads any more: set the keys on
both sides, then deploy the backend and the call agent together.

The kid values (`spaces-1`, `claw-1`, `runtime-1`, `spaces-ysweet-1`, `ysweet-1`, `spaces-mtls-1`, `mtls-1`) must match between the private key's
`*_KEY_ID` and the key name in the receivers' public-key maps.

## Rules

- A private key lives only in its own service's secret. Never put two services' private keys in
  one secret, and never give one service another's private key.
- Never put a private key in tool, MCP-server or sandbox environments. The runtime gives tools a
  signing function, not the key.
- Public keys are not secret, but keep them in the same secret store so they rotate together.

## Rotating a key

Public-key maps accept several kids, so a rotation needs no downtime:

1. Generate the new pair with a new kid (e.g. `claw-2`).
2. Add the new public key to every receiver's map next to the old one; deploy the receivers.
3. Switch the sender to the new private key and kid; deploy it.
4. Remove the old public key from the receivers' maps; deploy them; destroy the old private key.

Spaces also reads tokens it signed itself (agents' app tokens and bot notes), so it is a receiver of
its own key: for `spaces-*`, step 2 includes `CLAW_DELEGATION_PUBLIC_KEYS` on the Spaces backend and
worker, with both the old and the new public key. Claw's data plane is a receiver too
(`CLAW_SPACES_PUBLIC_KEYS`). Bot notes last a day, so wait a little over a day after step 3 before
step 4. If the old key leaked, don't wait: remove it everywhere at once.
