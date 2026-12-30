# Spaces tools in Claw: the call record loop

Claw agents read and write Xyne Spaces through two MCP servers: `xyne-spaces`
and `xyne-spaces-app-tools` (`SPACES_SERVERS` in
`packages/xyne-claw-shared/src/mcp/spaces-tools/servers.ts`). Their tools run in the Claw MCP
service (`apps/xyne-claw-mcp-service`), in its own process. Claw's data plane (the private
`apps/claw-encryption`) drives each call in rounds that we call the **call record loop**.

The rule this design keeps: **Spaces data is plaintext only in Spaces, the data plane and the MCP
service.** claw-auth routes calls and gates writes, but it never runs a Spaces tool. It never holds
Spaces text or Spaces ciphertext, and an approved write returns only short facts to it. Canvas
text works the same way: `/canvas/claw/:canvasId/content` and `/write` carry it as an encrypted field,
which the encryption service makes from the canvas and merges back into it.

## Who does what

| Component | Role in a Spaces tool call | Sees Spaces plaintext |
|---|---|---|
| claw runtime (`apps/xyne-claw`) | Calls the data plane's `POST /v1/tool`; gets sealed references back | No |
| claw-auth | Permissions and the write gate. Builds the dispatch: the run's Claw user token, plus a host token for the relay. Builds approval cards from facts. Serves the host relay | No (it still opens the canvases it fills itself, such as desk canvases) |
| data plane | Runs the loop: opens tokens, seals each Claw user call (its door, and its body's fields by the `claw` manifest), enforces the stopping rules, seals the result into references | Yes |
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
  D->>M: POST /v1/tools/dispatch, round 1, empty record
  M-->>D: needs.seal: the GET's id, method, path and digest
  D->>M: round 2, sealed[id]: the GET's door
  M->>S: GET /internal/claw/user/tickets/T-1, door header
  S-->>M: answer with ENC tokens
  M-->>D: needs.open and the new record entries
  Note over D: opens only tokens found in this call's record
  D->>M: round 3, opened tokens and the record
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
   (`/internal/claw/user/<area>/…`), each with its own door the data plane sealed: `{ jwt, iat,
   digest }` in the `x-xyne-claw-envelope` header, `digest` binding the call's method, path and
   body. A call with a body sends the JSON the data plane returned: the fields its `claw` manifest
   rule encrypts are sealed to the data plane's lane, the rest is plain (as the dashboard sends it).
   The manifest is fetched once per tool call (`GET /internal/claw/user/client-manifest`, recorded
   like any GET); Spaces answers it encrypted to the data plane, so only the data plane reads the
   rules.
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
  M->>S: GET /internal/claw/user/client-manifest
  M-->>D: needs.seal "bodies 0": POST /internal/claw/user/tickets, its body, digest and manifest
  Note over D: seals the rule's fields and a door with the approver's token
  D->>M: round 2, sealed["bodies 0"]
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
  fail by design: claw v3 and AI-screen chat approvals, a card approved by someone other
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
    "opened": { "ENC:v1|tk-1|…": "plain text" },
    // only with a Claw user token; by record entry, fresh every round until recorded
    "sealed": { "bodies 0": { "digest": "…", "door": "<sealed {jwt, iat, digest}>", "body": "{\"title\":\"ENC:v1|tk-1|…\"}" },
                "gets GET <url>": { "digest": "…", "door": "<sealed {jwt, iat, digest}>" } },
    // only once a download was opened; every round after
    "files": { "download GET <url>": { "contentType": "application/pdf", "data": "<base64 plaintext>" } },
    "record": {
      "gets":   [{ "key": "GET <url>", "status": 200, "answer": {} }],
      "bodies": [{ "k": 0, "method": "POST", "path": "/internal/claw/user/tickets/claw", "digest": "…", "status": 200, "answer": {} }],
      "host":   [{ "k": 0, "op": "attachments-ingest", "status": 200, "answer": {} }]
    }
  }
}
```

The MCP service answers with one of:

```jsonc
{ "ok": true, "result": { "content": "…", "citations": [], "facts": { "xyneId": "PLAT-0012" } } }
{ "ok": true, "needs": { "open": ["ENC:v1|tk-1|…"], "seal": [{ "id": "bodies 0", "method": "POST", "path": "…", "digest": "…", "body": {}, "manifest": "ENC:v1|tk-1|…" }],
                         "files": [{ "id": "download GET <url>", "contentType": "application/pdf", "container": "<base64 XEF1>" }],
                         "door": false, "record": { "gets": [], "bodies": [], "host": [] } } }
```

- Recorded answers are kept exactly as Spaces sent them, tokens included. `needs.record` holds only
  this round's new entries.
- `digest` is the base64url SHA-256 of `"<METHOD> <path>\n<body>"` (the plaintext body): it names
  the request. A sealed call is used only for the request it was sealed for. The door's own digest
  covers the body exactly as sent, which Spaces checks.
- `id` is the record entry the call becomes: `bodies <k>`, `gets GET <url>`, or `download GET <url>`
  for a byte download (never recorded, so sealed every round).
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
| Seals and doors are only for the dispatch's own Claw user token; two different tokens in one dispatch are refused | `Spaces tool needs a Claw user token`, 400 `…two different Claw user tokens` |
| A body is sealed only by a `claw` manifest Spaces answered with in this call, and only when it has a rule for the call | `Spaces tool named a manifest it was not given`, `claw manifest did not open`, `Spaces call has no claw manifest rule` |
| A file container is opened only for a tool that downloads files (`FILE_TOOLS`), and as the user only for a download sealed in this call | `Spaces tool asked to open a file it did not download` |
| The files of one call stay under 30 MiB together | `Spaces files too large` |
| Each `needs` must bring a new token, call to seal, file, record entry or (once) fresh doors | `Spaces tool made no progress` |
| A second door refusal in a row with nothing else new means Spaces refused the user | 403 `Spaces refused the call as the user` |

One audit row per call, with no content: `rounds`, `tokensOpened`, `requestsSealed`, `fieldsSealed` and `filesOpened` are added to
the `tool` and `mcp-execute` rows (`approval: "spaces-user"` for an approved write).

**In the MCP service**, for every request of every round (`xyne-spaces-client.ts`):

- **GET**: the record answers it by method and full URL. Otherwise it is sent once, with the lane
  header or (on the user door) its own door, asked for first in `needs.seal`, and recorded.
- **Body request k** (the k-th request with a body, in the order the tool issues them): when the
  record has entry k with the same method, path and digest, its answer is reused and the request is
  never sent again. Anything else fails the call with `Spaces replay diverged after a write.` On the
  user door with no `sealed["bodies <k>"]`, the round stops and asks for the seal (with the
  manifest token, fetched first).
- **Host op k** (attachment ingest): runs at most once, by order, and is
  recorded like a body request.
- **Every JSON answer**: whole-string tokens not yet in `opened` are requested and the round stops.
- **Door expiry**: Spaces refuses an expired door (older than 60 s) with a plain 401. The round
  stops with `needs.door`, and the next round brings fresh doors.
- **Stale manifest**: Spaces answers 409 `ENC_MANIFEST_STALE` when the rules changed under a call;
  it is recorded like any failure, and the next tool call fetches the new manifest.
- **Byte downloads** (`spacesFetchBuffer`) are not recorded; they run again when a round reaches
  them, with a door of their own. They ask for the file encrypted to the data plane
  (`x-file-encryption: XEF1`): Spaces serves a stored encrypted file no other way. The round stops
  with the container in `needs.files`, and later rounds read the opened bytes from `files`.
- The MCP service never logs tool data, tokens, doors or the record.

## Who the knowledge base tools read as

The `kb-*` tools run through the same loop. claw-auth picks their caller from the agent's KB access
(`knowledgeBaseDispatch`):

- **Anything the user can read** (`kbScope: USER`): the run's person, with their Claw user token.
  A run with no person behind it (a scheduled one) reads as the agent's bot.
- **Granted collections** (`COLLECTIONS`): the agent's bot, whoever asks. The collection must be
  readable by the bot in Spaces: public, or shared with it. Saving the agent's grants, or adding the
  agent to a workspace, shares the private ones with the bot as viewer
  (`POST /api/claw-agents/share-collections`), as the person doing it: they must have access
  themselves. The whole root collection is shared, even for one granted file or folder; the KB tools
  still keep to the grant. Taking the grant away, or switching the agent to `USER`, ends that share; a share made by
  hand in Spaces stays.

## The host relay

Attachment ingest needs claw-auth, so the MCP service calls
`POST /claw/api/v1/internal/spaces-tools/attachments/ingest` on claw-auth
(`routes/canvas-internal.ts`). The guard is the host token claw-auth minted into the dispatch
(`credentials.inline.hostToken`), sent as `x-claw-spaces-host-token`. It is an HMAC of claw-auth's
action-signing key, valid for 15 minutes, and bound to the call, the Spaces user, the workspace, the
server and the allowed ops (`lib/spaces-request-auth.ts`). Ingest goes on to the claw runtime's `/internal/attachments/ingest`, the same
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
- Attachment ingest goes through the host hook (`spaces-tools/host.ts`). Don't call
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
| MCP service | `CLAW_DATA_PLANE_PUBLIC_KEYS` | unchanged | verifies the data plane, its only caller |
| MCP service | `VESPA_QUERY_ENDPOINT` | optional | the benchmark lane's `onyx-bench-search` queries this address and no other (set it to the benchmark cluster); the Vespa tools need no Vespa settings |
| MCP service | `BRAIN_SEARCH` | new, optional | lists the `spaces-brain-*` tools; set it the same on claw-auth (the tool catalog) |
| backend | `ENABLE_BRAIN_SEARCH` | new, optional | serves `/api/vespaSearch/claw/brain/*` (404 when off); needs the gateway's brain embed route (EMBED_ROUTES) and a gateway that honours `X-Vespa-Summaries` |
| MCP service | `CLAW_SPACES_TRANSIT_VERSION` | no longer read | the lane now comes in the call record |
| claw-auth | `CLAW_DATA_PLANE_URL`, `CLAW_ENCRYPTION_URL` | unchanged, now required for Spaces | listing goes to `/v1/mcp/issued`, approved writes to `/v1/mcp/execute` |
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
claw-auth answers itself, the lane header the data plane
sends to claw-auth, and claw-auth's `CLAW_SPACES_TRANSIT_VERSION`.

## Errors and what they mean

| Message | Where | Meaning |
|---|---|---|
| `spaces-user-token-required` / `This Spaces action runs only as the person who approves it…` | data plane / claw-auth | An approved Spaces write without the approver's Claw user token |
| `Spaces refused the call as the user` (403) | data plane | Spaces refused the door twice in a row, fresh each time |
| `Spaces call has no claw manifest rule` | data plane | A Claw user call with a body whose route has no rule in the `claw` manifest (or no manifest named): never sent |
| `Spaces tool made no progress` | data plane | A `needs` reply asked for nothing new |
| `Spaces data left encrypted` | data plane | A result still held a token, so it is not sent on |
| `Spaces replay diverged after a write.` | MCP service | A replay issued a different body request than the one recorded |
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
  `CLAW_MCP_URL` at it, and give it `XYNE_CLAW_AUTH_URL`, `SPACES_BACKEND_URL` and
  the data plane's public keys. The data plane's audit lines show the rounds, tokens opened and bodies
  sealed of every Spaces call.
