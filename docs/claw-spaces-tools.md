# Spaces tools in Claw: the call record loop

Claw agents read and write Xyne Spaces through three MCP servers: `xyne-spaces`, `xyne-dashboard`
and `xyne-spaces-app-tools` (`SPACES_SERVERS` in
`packages/xyne-claw-shared/src/mcp/spaces-tools/servers.ts`). Their tools run in the Claw MCP
service (`apps/xyne-claw-mcp-service`), in its own process. Claw's data plane (the private
`apps/claw-encryption`) drives each call in rounds that we call the **call record loop**.

The rule this design keeps: **Spaces data is plaintext only in Spaces, the data plane and the MCP
service.** claw-auth routes calls and gates writes, but it never runs a Spaces tool. It never holds
Spaces text or Spaces ciphertext, and an approved write returns only short facts to it. Canvas
content is the one exception: claw-auth still opens canvases behind the host relay, because the
encryption service refuses canvas keys.

## Who does what

| Component | Role in a Spaces tool call | Sees Spaces plaintext |
|---|---|---|
| claw runtime (`apps/xyne-claw`) | Calls the data plane's `POST /v1/tool`; gets sealed references back | No |
| claw-auth | Permissions and the write gate. Builds the dispatch: the run's Claw user token, plus a host token for the relay. Builds approval cards from facts. Serves the host relay | No (canvases excepted) |
| data plane | Runs the loop: opens tokens, seals envelopes as the user, enforces the stopping rules, seals the result into references | Yes |
| MCP service | Runs the tool on plaintext against the call record. Calls Spaces and claw-auth's relay. Never calls the data plane | Yes |
| Spaces backend | Answers Claw-lane calls with sealed fields encrypted to the data plane (`ENC:v1\|tk-…`); the Claw user door | Yes |

## A tool call in a run (a read)

```mermaid
sequenceDiagram
  participant C as claw runtime
  participant D as data plane
  participant A as claw-auth
  participant M as MCP service
  participant S as Spaces
  C->>D: POST /v1/tool
  D->>A: POST /claw/api/v1/sessions/:id/mcp/call
  A-->>D: dispatch, carrying the user token and a host token
  D->>M: POST /v1/tools/dispatch, round 1, empty record, door envelope
  M->>S: GET /internal/claw/user/tickets/claw, envelope header
  S-->>M: answer with ENC tokens
  M-->>D: needs.open and the new record entries
  Note over D: opens only tokens found in this call's record
  D->>M: round 2, opened tokens and the record
  Note over M: replays the GET from the record, tool runs on plaintext
  M-->>D: result
  Note over D: no ENC token left, seal into references
  D-->>C: references only
```

1. claw calls `POST /v1/tool`. The data plane asks claw-auth (`/sessions/:id/mcp/call`), which checks
   permissions and the write gate. It then answers with a `dispatch`, for every server, Spaces
   included. A Spaces dispatch carries the run's Claw user token, and a host token for canvas and
   attachment ingest.
2. For a Spaces server (`action: "call"`), the data plane posts the dispatch to the MCP service with
   a `spaces` field: the call record. It keeps doing so until the MCP service answers `result`.
3. Each round, the MCP service runs the tool from the start against the record. Its Spaces requests
   ask for the data plane's lane (`x-claw-transit-lane`), so sealed fields come back encrypted to
   the data plane. With a Claw user token they go through the Claw user door
   (`/internal/claw/user/<area>/…`) with an envelope the data plane sealed.
4. When an answer holds tokens it hasn't been given yet, the MCP service records the answer, stops
   the tool, and asks for them in `needs.open`. Tool code never sees ciphertext.
5. The result goes through the data plane's usual citing and sealing. claw only gets references.

## An approved write

Inside a run a write never runs. claw-auth's write gate answers with a `pendingAction`, tells the
model it is queued, and posts an Approve/Decline card after the agent's reply.

```mermaid
sequenceDiagram
  participant P as approver in Spaces
  participant A as claw-auth
  participant D as data plane
  participant M as MCP service
  participant S as Spaces API
  P->>A: Approve, a signed event with the approver's Claw user token
  A->>D: POST /v1/mcp/execute, proof spacesUser, no stored credential
  D->>M: round 1, empty record
  M-->>D: needs.seal k=0, POST /internal/claw/user/tickets/claw and its digest
  Note over D: seals the body with the approver's token
  D->>M: round 2, sealed[0]
  M->>S: POST /internal/claw/user/tickets/claw, sent once
  S-->>M: the new ticket with ENC fields
  M-->>D: needs.open and record.bodies[0]
  D->>M: round 3, opened tokens
  Note over M: replays body 0 from the record, never resends it, adds facts
  M-->>D: result with facts
  D-->>A: facts only
  A-->>P: the card shows the facts, e.g. Ticket PLAT-0012
```

- Only the approver's own Claw user token can run the write. Without it, claw-auth refuses first
  (`This Spaces action runs only as the person who approves it…`), and the data plane answers 403
  `spaces-user-token-required`. There is no fallback to the agent. Paths that have no such token
  fail by design: claw v3 and AI-screen chat approvals, WhatsApp, a card approved by someone other
  than the write's owner, and Spaces connector health checks.
- The data plane returns `{ isError?, httpStatus?, facts? }` and never the result's text. Facts are
  the keys `id`, `xyneId`, `url`, `kind` and `count`, each a short string (512 at most). The
  card and the run's continuation are built from them. The agent reads details with a tool if it
  needs them.
- Other connectors' approvals are unchanged.

## The contract: one round

The data plane adds one field to the existing `POST /v1/tools/dispatch`. Only the data plane may
send it: the MCP service answers 400 when it comes from claw-auth, and 403 when claw-auth tries to
call a Spaces tool. Types: `packages/xyne-claw-shared/src/mcp/protocol.ts`.

```jsonc
{
  "...": "the dispatch claw-auth built",
  "spaces": {
    "round": 2,                                  // logs and checks only
    "lane": "1",                                 // the data plane's transit key version
    "doorEnvelope": "<sealed {jwt, iat}>",       // only with a Claw user token; fresh every round
    "opened": { "ENC:v1|tk-1|…": "plain text" },
    "sealed": { "0": { "digest": "…", "envelope": "<sealed {jwt, iat, payload}>" } },
    "record": {
      "gets":   [{ "key": "GET <url>", "status": 200, "answer": {} }],
      "bodies": [{ "k": 0, "method": "POST", "path": "/internal/claw/user/tickets/claw", "digest": "…", "status": 200, "answer": {} }],
      "host":   [{ "k": 0, "op": "canvas-read", "status": 200, "answer": {} }]
    }
  }
}
```

The MCP service answers with one of:

```jsonc
{ "ok": true, "result": { "content": "…", "citations": [], "facts": { "xyneId": "PLAT-0012" } } }
{ "ok": true, "needs": { "open": ["ENC:v1|tk-1|…"], "seal": [{ "k": 0, "method": "POST", "path": "…", "digest": "…", "body": {} }],
                         "door": false, "record": { "gets": [], "bodies": [], "host": [] } } }
```

- Recorded answers are kept exactly as Spaces sent them, tokens included. `needs.record` holds only
  this round's new entries.
- `digest` is the base64url SHA-256 of `"<METHOD> <path>\n<body>"`. A sealed envelope is used only
  for the body it was sealed for.
- The record lives for one tool call and only grows. It is not a cache: the next call fetches
  fresh data.

## The rules

**In the data plane** (`apps/claw-encryption/src/plane/spaces_transit.rs`, `call_record_loop`). The
loop has no round cap; these rules end it:

| Rule | Fails with |
|---|---|
| The whole loop shares the tool call's deadline (660 s); each round gets what is left | 504 `Spaces tool timed out` |
| A serialized record stays under 16 MiB | `Spaces call record too large` |
| A result must hold no `ENC:v1\|tk-` token | `Spaces data left encrypted` |
| The record only grows; an entry never changes | `Spaces call record changed` |
| Only tokens from this call's recorded Spaces answers are opened | `Spaces tool asked to open a token it was not given` |
| Seals and door envelopes are only for the dispatch's own Claw user token; two different tokens in one dispatch are refused | `Spaces tool needs a Claw user token`, 400 `…two different Claw user tokens` |
| Each `needs` must bring a new token, body, record entry or (once) a fresh door envelope | `Spaces tool made no progress` |
| A second fresh door envelope in a row with nothing else new means Spaces refused the user | 403 `Spaces refused the call as the user` |

One audit row per call, with no content: `rounds`, `tokensOpened` and `bodiesSealed` are added to
the `tool` and `mcp-execute` rows (`approval: "spaces-user"` for an approved write).

**In the MCP service**, for every request of every round (`xyne-spaces-client.ts`):

- **GET**: the record answers it by method and full URL. Otherwise it is sent once, with the lane
  header or the door envelope, and recorded.
- **Body request k** (the k-th request with a body, in the order the tool issues them): when the
  record has entry k with the same method, path and digest, its answer is reused and the request is
  never sent again. Anything else fails the call with `Spaces replay diverged after a write.` On the
  user door with no `sealed[k]`, the round stops and asks for the seal.
- **Host op k** (canvas read or edit, attachment ingest): runs at most once, by order, and is
  recorded like a body request.
- **Every JSON answer**: whole-string tokens not yet in `opened` are requested and the round stops.
- **Door expiry**: Spaces refuses an expired envelope (older than 60 s) with a plain 401. The round
  stops with `needs.door`, and the next round brings a fresh envelope.
- **Byte downloads** (`spacesFetchBuffer`) are not recorded; they simply run again when a round
  reaches them.
- The MCP service never logs tool data, tokens, envelopes or the record.

## The host relay

Canvas content and attachment ingest need claw-auth, so the MCP service calls
`POST /claw/api/v1/internal/spaces-tools/{canvas/read, canvas/edit, attachments/ingest}` on claw-auth
(`routes/canvas-internal.ts`). The guard is the host token claw-auth minted into the dispatch
(`credentials.inline.hostToken`), sent as `x-claw-spaces-host-token`. It is an HMAC of claw-auth's
action-signing key, valid for 15 minutes, and bound to the call, the Spaces user, the workspace, the
server and the allowed ops (`lib/spaces-request-auth.ts`). Canvas ops also require `body.userId` to
be the token's user. Ingest goes on to the claw runtime's `/internal/attachments/ingest`, the same
forward `routes/attachments.ts` uses.

## Writing or changing a Spaces tool

- Make every Spaces request through `spacesFetch`, `appFetch` or `spacesAppFetch`. Those are
  recorded, so a write is sent at most once however many rounds the call takes. Use
  `spacesFetchBuffer` only for bytes.
- Put times into a request with `spacesNow()`, never `Date.now()`. Spaces encrypts every answer with
  a fresh IV, so a URL that changes every round would bring new tokens every round and never finish.
- A write tool returns its card facts with `withFacts(result, { id, xyneId, url, kind, count })`.
  Facts are the only thing claw-auth learns about an approved write, so never put sealed text in
  them.
- Canvas and attachment ingest go through the host hooks (`spaces-tools/host.ts`). Don't call
  claw-auth or the claw runtime directly.
- A tool runs without approval only when it is in `readTools` of both adapters
  (`connectors/adapters/xyne-spaces.ts` and `xyne-spaces-app-tools.ts`). Everything else asks.
- New tools show up in the agent-config picker after claw-auth lists them: `listToolsForUser`
  records each Spaces listing in the tool catalog.
- The Vespa tools (`spaces-vespa-search`, `spaces-corpus-scan`, `spaces-evidence-pack`) are always
  listed and are read tools. They call the backend's `/api/vespaSearch/claw/areas/*` routes, and
  `spaces-user-activity-context` calls `/api/vespaSearch/claw/activity-profile`. The backend builds the
  queries with the caller's access and workspace, queries through the encryption gateway, and answers
  its encrypted values re-encrypted for Claw; the tool only formats them.
- The second brain's tools (`spaces-brain-search`, `spaces-brain-read-page`, `spaces-brain-read-source`,
  `spaces-brain-folders`) are listed only with `BRAIN_SEARCH` on, and are read tools for a user (`userOnly`: a bot has
  no brain). They call `/api/vespaSearch/claw/brain/*`, which answers 404 unless the backend has `ENABLE_BRAIN_SEARCH`.
  The backend adds the caller's workspace, org and access to every `brain_*` query (`clawBrain.ts`), and answers the
  gateway's `_enc` twins re-encrypted for Claw. The access clause depends on the brains being read:
  - **Calls:** the caller's own brain, built from the calls they were in: `ownerId contains <userId>`.
  - **Channel wiki:** pages readable by the channel's members,
    `permissions contains <userId>`, imported from the channel's `chat_container` through `channelRef`.
  - **Both:** the two clauses joined with `or`.

  A page read lists everything the page refers to, with titles:
  - its links;
  - `partOf`;
  - an event's `affects`, `causedBy`, `supersedes` and `participants`;
  - "Linked from".

  Those references are encrypted in the answer, so the tool reads them first, then names them with one
  `POST /api/vespaSearch/claw/brain/titles` call. A read-source shows the source's synopsis.
  **Encrypted answers per request.** The Claw routes read Vespa hits as they are, with no Postgres refill, so they need
  the encrypted twins, while cmd+K reads the same schemas hashed and refills from Postgres.
  - `runVespa` in `claw.controller.ts` sends `X-Vespa-Summaries: encrypted` through `vespaClient.search(…,
    { encryptedSummaries: true })`. The gateway serves that one search from the twins.
  - Every other search keeps hashed values.
  - `scripts/validate-unreadable-boundaries.sh` pins where `encryptedSummaries` may be set (the client, and the Claw
    controller).
  Each tool takes `scope`: `calls`, `channels` or `all` (the default), for a toggle in the UI. Like the area routes'
  `file` access, the caller is bound once and named by both clauses. Search sends the `meaning` sentence as `query`, which the gateway embeds with the brain's model, and the
  `keywords` as a bound `@keywords`, hashed term by term. No tool can name a `brain_*` schema any other way.

## Configuration and deploy

| Service | Variable | Status | What for |
|---|---|---|---|
| MCP service | `XYNE_CLAW_AUTH_URL` | new here | claw-auth's internal URL, for the host relay (default `http://localhost:3003`) |
| MCP service | `PUBLIC_SPACES_URL` | newly needed | the public Spaces URL for links in tool output; without it links fall back to the internal `SPACES_BACKEND_URL` |
| MCP service | `SPACES_BACKEND_URL` | now required | the only Spaces origin the tools call; a dispatch can't choose another |
| MCP service | `CLAW_DATA_PLANE_PUBLIC_KEYS`, `CLAW_SERVICE_PUBLIC_KEYS` | unchanged | verify the data plane (calls) and claw-auth (listing) |
| MCP service | `VESPA_QUERY_ENDPOINT` | optional | only the benchmark lane's `onyx-bench-search`; the Vespa tools need no Vespa settings |
| MCP service | `BRAIN_SEARCH` | new, optional | lists the `spaces-brain-*` tools; set it the same on claw-auth (the tool catalog) |
| backend | `ENABLE_BRAIN_SEARCH` | new, optional | serves `/api/vespaSearch/claw/brain/*` (404 when off); needs the gateway's brain embed route (EMBED_ROUTES) and a gateway that honours `X-Vespa-Summaries` |
| MCP service | `CLAW_SPACES_TRANSIT_VERSION` | no longer read | the lane now comes in the call record |
| claw-auth | `CLAW_MCP_URL`, `CLAW_DATA_PLANE_URL`, `CLAW_ENCRYPTION_URL` | unchanged, now required for Spaces | listing goes to the MCP service; approved writes go to `/v1/mcp/execute` |
| claw-auth | `CLAW_SPACES_TRANSIT_VERSION` | no longer read | keep it set until the cleanup, for a rolled-back claw-auth |
| data plane | `CLAW_MCP_URL` and the Spaces transit key settings | unchanged | the loop uses the existing dispatch path and keys |

`SPACES_FETCH_ATTACHMENT_INGEST_TIMEOUT_MS` is no longer read. Ingest waits up to 120 s, claw-auth's
own limit for attachment ingest. No database migration, new key or new secret is needed: the host
token reuses claw-auth's action-signing key.

**Network.** The MCP service must reach claw-auth (`/claw/api/v1/internal/spaces-tools/*`) and the
Spaces backend; only the benchmark lane's `onyx-bench-search` reaches Vespa itself. Where the mesh limits callers, allow those
paths, and consider limiting the relay paths to the MCP service's service account.

**Order.** (1) The data plane: additive, and it keeps serving an older claw-auth. (2) The MCP service
with its env. (3) The Spaces backend, which now encrypts Claw-lane answers even with the transit
proxy off; it can go any time before claw-auth. (4) claw-auth, last: this is the cutover. Rollback
is the previous claw-auth image.

**Later cleanup**, once the cutover is stable: remove the data plane's `open_text` for results
claw-auth answers itself, the claw-auth arm of `/v1/spaces/envelope`, the lane header the data plane
sends to claw-auth, and claw-auth's `CLAW_SPACES_TRANSIT_VERSION`.

## Errors and what they mean

| Message | Where | Meaning |
|---|---|---|
| `spaces-user-token-required` / `This Spaces action runs only as the person who approves it…` | data plane / claw-auth | An approved Spaces write without the approver's Claw user token |
| `Spaces refused the call as the user` (403) | data plane | Spaces refused the door twice in a row with a fresh envelope |
| `Spaces tool made no progress` | data plane | A `needs` reply asked for nothing new |
| `Spaces data left encrypted` | data plane | A result still held a token, so it is not sent on |
| `Spaces replay diverged after a write.` | MCP service | A replay issued a different body request than the one recorded |
| `Spaces tools run only for the data plane` (403) | MCP service | claw-auth tried to call a Spaces tool directly |
| `Invalid Spaces host token` (403) | claw-auth relay | A relay call without a valid, unexpired token for that op |

## Code map

| Area | Files |
|---|---|
| Call record (MCP side) | `packages/xyne-claw-shared/src/mcp/xyne-spaces-client.ts` (`runWithSpacesRecord`, `recordedSpacesRequest`, `recordedHostOp`, `spacesNow`) |
| Contract | `packages/xyne-claw-shared/src/mcp/protocol.ts` (`SpacesCall`, `SpacesNeeds`, `SpacesFacts`, relay path and header) |
| Tool runner and host hooks | `packages/xyne-claw-shared/src/mcp/spaces-tools/servers.ts`, `host.ts` |
| MCP service | `apps/xyne-claw-mcp-service/src/app.ts` (caller rules), `main.ts` (host relay client) |
| claw-auth | `src/mcp/runner.ts` (dispatch, approved writes), `src/routes/mcp.ts`, `src/routes/flow-action.ts` (cards from facts), `src/routes/canvas-internal.ts` (relay), `src/lib/spaces-request-auth.ts` (host token), `src/lib/data-plane.ts` (`executeSpacesCall`) |
| Data plane (private) | `apps/claw-encryption/src/plane/spaces_transit.rs` (loop), `tool.rs`, `mcp.rs` (`spacesUser`) |
| Spaces backend | `apps/backend/src/framework/api.ts` (Claw-lane answers), `src/api/sdlc/claw/claw.controller.ts` |

## Testing

- Unit tests: `packages/xyne-claw-shared` (`xyne-spaces-client.test.ts`, `spaces-tools/*`),
  `apps/xyne-claw-mcp-service` (`mcp-service.test.ts`), claw-auth (`mcp/runner.*.test.ts`,
  `lib/data-plane.test.ts`), and the data plane's `tests/plane.rs`. The data plane tests cover a
  2-round read, a 3-round write sent once, the no-progress failure, an unknown token, two differing
  user tokens, a leftover token, `spaces` from claw-auth, and an execute with `spacesUser`.
- Locally, run the MCP service with `pnpm -C apps/xyne-claw-mcp-service dev`. Point the data plane's
  and claw-auth's `CLAW_MCP_URL` at it, and give it `XYNE_CLAW_AUTH_URL`, `SPACES_BACKEND_URL` and
  the two caller key sets. The data plane's audit lines show the rounds, tokens opened and bodies
  sealed of every Spaces call.
