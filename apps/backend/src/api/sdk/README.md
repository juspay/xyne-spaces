# `/api/sdk` — the Xyne Spaces public API

The HTTP surface behind [`@xyne/spaces-sdk`](https://www.npmjs.com/package/@xyne/spaces-sdk).
It authenticates the caller's Spaces session (the dashboard's cookie, or the same JWT as a
Bearer header), then hands the work to code the product itself already runs.

That last point is the design. This directory contains **no business logic** — no
ACL, no search ranking, no sequence allocation, no indexing. Those live in the
Zero catalog and the product controllers, and are reached from here unchanged. A
request through `/api/sdk` and the same action taken in the app converge on the
same function within a few frames of stack.

---

## Layout

| File | Owns |
|---|---|
| `v1/mapper.ts` | SDK operation id → catalog operation or route |
| `v1/parser.ts` | SDK operation id → the arguments its target expects |
| `v1/index.ts` | Running an operation call (`runOperation`) for `/query` and `/mutate`, and the v3 router (`createSdkVersionRouter`, the dispatcher) |
| `v1/types.ts` | Shared types for the two above |
| `v3/index.ts` | v3, the live version: v1's operation ids and routes (`V3`) |
| `operations.ts` | v3's operation resolver, importable without the router (the request-body decrypt uses it) |
| `encryption-rules.ts` | The answer of `GET /encryption-rules`: operation id → client-encrypted Zero mutator, and its mention fields |
| `retired.ts` | v1 and v2: their operation endpoints answer `503 unavailable` |
| `claw/proxy.ts` | `/claw/api/...`: Claw's product API, relayed as the caller |
| `claw/allowlist.ts` | Which Claw routes the proxy forwards |
| `claw/session.ts` | The caller's session, rebuilt as the cookie Claw reads |
| `query.ts` | Run one catalog query |
| `mutation.ts` | Run one catalog mutator |
| `direct.ts` | The SDK dispatcher: every address of `/api/sdk/v3`, each running a typed route (`callTyped`) |
| `sdk.controller.ts`, `sdk-routes.ts` | The SDK API's own typed routes (`sdkApi` in `@xyne/spec`: `/query`, `/mutate`, `/encryption-rules`, the Claw relay, and the operations with no product route to share), plus `/version`, `/health` and the retired versions' endpoints (`api.sdk`, `api.sdkRetired`) |
| `controllerError.ts` | A typed route's refusal as the SDK error for its status |
| `handler.ts` | Request id, and the one error envelope |
| `errors.ts` | The error catalog, and `SdkApiError` |
| `schemas/search.ts` | The search request schema |
| `index.ts` | Router assembly |

`v1/` is the half that matters. Everything else is plumbing shared with the
product.

---

## Authentication

The SDK acts with the user's own Spaces session from Xyne SSO; there is no
SDK-specific token. `authenticateSdk` (`middleware/sdkAuth.ts`) takes it two ways:

- **`Authorization: Bearer <session JWT>`**, which only `/api/sdk` accepts
  (`authMiddleware.authenticateWithBearer`). A browser cannot send a `Cookie`
  header, so this is how a browser client authenticates. The workspace is the
  token's own; an `x-workspace-id` naming another is refused.
- **The session cookie** (`xyne_ws_<ws>_token`, workspace from `x-workspace-id`,
  else `xyne_last_workspace`), as the dashboard sends it. A Bearer that is a
  session JWT is used instead; any other Bearer (an app's bot token, a gateway's
  own) is ignored and the cookie answers. A session JWT that fails is refused
  as itself (`TOKEN_EXPIRED` can be refreshed), never swapped for the cookie.

Whatever authenticated the call is the one session it acts as: the cookie sent
on to claw-auth is rebuilt from that token (`claw/session.ts`), never copied
from the request.

Either way every check of `authMiddleware.authenticate` runs: the JWT, a revoked
session, a user removed from the workspace or org, the email-domain policy. An
app guest token (aud `xyne-spaces-token`) as Bearer is resolved separately, as
before. Cross-origin browsers are served only from the CORS allow-list
(`CORS_ORIGIN`, plus `FRONTEND_URL`).

### Authorization

There is none here beyond identity. The SDK acts as the logged-in user, and
**Zero's per-table ACL** — folded into every query AST and every wrapped
transaction — decides what that user may read and write. It is the same boundary
the app runs behind, which is the point: a second authorization model would be a
second thing to keep correct.

---

## Transit encryption

v3 runs behind the backend's transit encryption (XYNE-67075), the same as the
dashboard. The SDK (0.3.0 and later) does its half:

- **Key.** It generates a P-256 key pair, registers the public key with
  `POST /api/sdk/v3/transit/register` (stored against the auth session's `sid`)
  and derives its AES-256-GCM keys from the server keys that call returns.
  The dashboard's transit routes are served under v3 as typed direct routes
  (`direct.ts`), behind the SDK's login and run through their own controllers:
  `GET /transit/config`, `GET /transit/server-keys`, `POST /transit/register`
  (the route's own per-session rate limit, refused as `rate_limited`) and
  `GET /encryption-manifest`. Session callers only: an app guest token gets
  `forbidden`. The artifact bridge never forwards these four, since an app's
  request runs as the viewer's dashboard session, whose key `register` would
  replace. SDK 0.3.0–0.3.3 call the dashboard's `/api/transit/*` and
  `/api/encryption-manifest` with the cookie, which still works.
- **Responses.** `encryptResponseBodyMiddleware` encrypts every JSON response
  for the session's registered key (`ENC:v1|tk-<version>|…`); the SDK decrypts.
  Event streams are not encrypted. A session with no registered key gets
  `400 TRANSIT_KEY_REQUIRED` for any body that needs encrypting.
- **Client-encrypted writes.** A Zero mutator with a manifest `MUTATOR` rule must
  arrive with the rule's `client: true` fields encrypted. The SDK reads the rules
  from the client manifest (`GET /api/sdk/v3/encryption-manifest`, encrypted for
  its key) and learns which operation runs which ruled mutator from
  `GET /api/sdk/v3/encryption-rules`
  (`{ ops: { [opId]: { mutator, mentionFields } } }`). It expands mention
  shorthand in a `mentionFields` field before encrypting it, since the server
  expands those (`MENTION_FIELDS` in `v1/parser.ts`) but leaves ciphertext alone.
- **Server side of a write.** The request-body decrypt leaves a `/mutate` call
  whose op runs a Zero mutator alone (`sdkMutatorNameFor` in `operations.ts`),
  as it does a Zero push, and `/mutate` passes the caller's transit identity to
  `runCatalogMutation`. Its `prepareEncryptedMutations` sends a ruled mutator's
  args to the encryption service exactly as for a Zero push, and refuses
  transit ciphertext in the args of a mutator without a rule.
  Its verdicts surface as `validation_failed` with the service's code as
  `reason` (`ENC_MANIFEST_STALE`: refetch the manifest and resend;
  `TRANSIT_KEY_REQUIRED`: register again), or `503 unavailable` with
  `reason: ENC_NOT_CONFIGURED`.

---

## Endpoints

### Service

| | | |
|---|---|---|
| `GET` | `/api/sdk/version` | Build identity. **Unauthenticated** |
| `GET` | `/api/sdk/health` | Read availability. **Unauthenticated** |

Both are mounted *before* the auth middleware on purpose, so a probe can tell
"the API is misconfigured" from "your session is bad".

### Versions

`/api/sdk/v3` is the only version served. Its operation ids, parsers and direct
routes are v1's (the code still lives in `v1/`, which every version builds on);
`V3_OVERRIDES` in `operations.ts` is where an id would change meaning. v3 is the
version that speaks transit encryption (see [Transit encryption](#transit-encryption)).

`/api/sdk/v1` (SDK 0.1.x) and `/api/sdk/v2` (SDK 0.2.x) are **retired**: they
predate transit encryption, so their operation endpoints (`POST /query` and
`POST /mutate`, where every call of those clients goes) answer `503 unavailable`
with `reason: "api_version_retired"` and an upgrade message. They are typed routes
with no login (`api.sdkRetired`), mounted whether or not the SDK API is enabled,
so an old client gets that answer with any session or none. Their other
addresses are unknown addresses (`404`).

Tables below write `v3`.

### v3

| | | |
|---|---|---|
| `POST` | `/api/sdk/v3/query` | `{ op, args }` → `{ data }` |
| `POST` | `/api/sdk/v3/mutate` | `{ op, args }` → `{ success: true, generated? }` |

This pair is the bulk of the API: **492 operation ids**, 9 of them retired. `op` is an
**SDK operation id** — `tickets.listKanban`, `channels.join` — not the name of a
Zero operation. `v1/mapper.ts` resolves it; `v1/parser.ts` shapes the arguments;
the target's own zod schema validates the result.

That indirection is the point of versioning the surface. A caller never names a
catalog operation, so renaming one, or superseding it with a `…V3`, moves a line
in `mapper.ts` instead of breaking every installed client.

The endpoint must agree with the operation's kind: posting a mutator to `/query`
is a 400, not a silent read, because reads go to the replica pool and writes open
a transaction.

`generated` carries any row id the parser minted — Zero's optimistic-write model
expects the writer to supply primary keys, so v1 mints them server-side and hands
them back rather than making a caller invent them.

Two other kinds of id:

- **Retired** — a shipped id whose catalog operation was removed with no faithful
  successor. It answers `404 not_found`, `Operation "<id>" was retired: <reason>`,
  on either endpoint, and the reason says what to use instead.
- **Direct** — an id that resolves to a route below (`calls.initiate`, `calls.join`,
  `calls.leave`). Accepted on either endpoint; the request is re-entered into the
  route with the parsed arguments as its body, and the response is the route's.

Every catalog query and mutator should be mapped here or listed in
`v1/exclusions.json` with a reason. Nothing enforces this automatically, so a
change to the catalog needs a matching change to one of the two.

Retargets that change what an existing id returns:

- `boards.list` (now `getAllBoardsList`) and `boards.listByProject` (now
  `boardsListByProject`) return **board columns only**. The queries they used
  to target also returned each board's stages; fetch those with
  `boards.listStagesForBoards`. `boards.listByProject` and
  `boards.listByProjectLite` now run the same query.
- `tickets.listByProject` returns **one page** of the project's non-archived
  tickets (`tableTicketsPage`), newest first: `limit` rows after the optional
  `start` cursor. It used to return the whole project. `limit` is capped at 500
  (as is `tickets.listTable`'s); read further with `start`, the last row's
  `{ id, createdAt }`.

### Direct

Versioned REST routes for what is not a catalog entry — server-side allocation,
multipart uploads, search, and identity:

| | |
|---|---|
| `GET /api/sdk/v3/me` | Who the session acts as |
| `POST /api/sdk/v3/channels` | Create a channel |
| `POST /api/sdk/v3/channels/check-duplicate` | Name availability |
| `POST /api/sdk/v3/tickets` | Create a ticket (sequence allocator). A `stageName` must name a stage on `boardId` (which is then required), and is refused on Flow boards; the app's own route would silently use the first stage instead |
| `POST /api/sdk/v3/channels/:channelId/conversations` | Start a thread with attachments |
| `POST /api/sdk/v3/attachments` | Upload entity attachments |
| `POST /api/sdk/v3/draft-attachments` | Upload draft attachments |
| `GET /api/sdk/v3/search` | Vespa search |
| `GET /api/sdk/v3/search/schema` | Field definitions for a search index |
| `POST /api/sdk/v3/calls/initiate` | `{ channelId, callType, invitedUserIds?, conversationId? }` → `{ token, livekitUrl, externalId, callId, roomLink, channelId, scopeType }` or `{ pending: true }` |
| `POST /api/sdk/v3/calls/join` | `{ callId }` (the external id) → `{ token, livekitUrl, externalId, roomLink, channelId, scopeType }` or `{ pending: true }`. Workspace-scoped, as `/api/calls/join` |
| `POST /api/sdk/v3/calls/:callId/leave` | → `{}` (legacy no-op; the media webhook records leaving) |

Responses are the product controller's body without its `success` flag (or its
`{ success, data }` envelope). All run as the caller; the database ACL and tenant
scope apply as they do for the dashboard.

#### Users, DMs, channels, conversations

| | |
|---|---|
| `GET /api/sdk/v3/me/affinity` | → `{ channelWeights, userWeights }` |
| `GET /api/sdk/v3/users/search` | `?q&limit&offset` → `{ data, pagination }`; rows omit `authProvider` and `orgMemberId` |
| `GET /api/sdk/v3/me/dms` | → `{ channels, total }` |
| `POST /api/sdk/v3/me/dms` | `{ participantIds, message?, forwardedMessage?, silent? }` → the DM channel |
| `GET /api/sdk/v3/channels/search` | `?q&limit&types` → `{ results, total, query, limit, types }` (mention search) |
| `POST /api/sdk/v3/channels/member-counts` | `{ channelIds }` → `{ counts }` |
| `GET /api/sdk/v3/channels/:channelId/members` | → `{ members }`; members only |
| `GET /api/sdk/v3/conversations/threads` | `?limit&cursor&sort` → `{ threads, nextCursor, hasMore }` |
| `GET /api/sdk/v3/conversations/recent-visited` | → `{ days, channels }` |
| `GET /api/sdk/v3/conversations/by-message/:messageId` | → the conversation row. 404 unless the caller could read that message (workspace, private-channel membership, `visibleTo`) |

#### Notifications and daily brief

| | |
|---|---|
| `GET /api/sdk/v3/notifications` | `?page&limit&status` (limit ≤ 100) → `{ notifications, pagination }` |
| `GET /api/sdk/v3/notifications/unread-count` | → `{ count }` |
| `PATCH /api/sdk/v3/notifications/mark-all-read` | → `{}` |
| `PATCH /api/sdk/v3/notifications/:id/read` | `{ channelId?, conversationId? }` → `{}` |
| `PATCH /api/sdk/v3/notifications/:id/dismiss` | → `{}` |
| `GET`/`PUT /api/sdk/v3/notifications/preferences` | Per-type `{ browserEnabled, emailEnabled, slackEnabled }`; `PUT` → `{}` |
| `GET /api/sdk/v3/daily-brief/latest` | Today's (or the latest) brief |
| `GET /api/sdk/v3/daily-brief/history` | `?limit` |
| `GET /api/sdk/v3/daily-brief/dates` | `?limit` |
| `GET /api/sdk/v3/daily-brief/by-date/:date` | `:date` is `YYYY-MM-DD` |
| `GET`/`PUT /api/sdk/v3/daily-brief/config` | `{ enabled?, instructions?, instructionsEnabled? }` |
| `GET`/`PUT /api/sdk/v3/daily-brief/settings` | `{ agentSlug }`; the write is org-admin only, enforced by claw-auth |

#### Radar

| | |
|---|---|
| `GET /api/sdk/v3/radar/feed/pending-me` | → `{ threads }` |
| `GET /api/sdk/v3/radar/feed/waiting-on` | → `{ threads }` |
| `GET /api/sdk/v3/radar/feed/pending-others` | `?page&mutedPage&pageSize&holders&channels&createdFrom&createdTo` → a page; without `page`, `{ threads }` |
| `POST /api/sdk/v3/radar/items/:itemId/resolve` | → the action result |
| `POST /api/sdk/v3/radar/items/:itemId/dismiss` | → the action result |
| `GET /api/sdk/v3/radar/rules` | → `{ rules }` |
| `POST /api/sdk/v3/radar/rules` | `{ conditions }` → `{ rule }`; at most `MAX_RULES` |
| `PATCH /api/sdk/v3/radar/rules/:ruleId` | `{ conditions }` → `{ rule }` |
| `DELETE /api/sdk/v3/radar/rules/:ruleId` | → `{ id }` |

#### Emojis, canvases, tickets

| | |
|---|---|
| `GET /api/sdk/v3/emojis` | → the workspace's custom emojis |
| `GET /api/sdk/v3/emojis/:emojiId` | → one emoji |
| `POST /api/sdk/v3/emojis` | Multipart `file` (≤ 256 KB) + `name` → the emoji |
| `DELETE /api/sdk/v3/emojis/:emojiId` | → `{}`; creator only |
| `POST /api/sdk/v3/canvases/create` | `{ title, markdown?, visibility?, channelId? }` → `{ id, title, url, visibility, channelId }`; a `channelId` must be one the caller belongs to. A transit client sends no `markdown` and writes it with the PATCH |
| `GET /api/sdk/v3/canvases/:canvasId/markdown` | → `{ id, title, markdown, url }`; the content of the live document, converted to Markdown; view access required. A canvas with a content key answers a transit session `{ id, title, url, content, canvasContentKey }` (the blob and its key sealed for that session; the backend never decrypts) and anyone else 409 `CANVAS_ENCRYPTED` |
| `PATCH /api/sdk/v3/canvases/:canvasId/markdown` | `{ markdown }` → `{ id, title, url }`; replaces the content (whiteboards in it are kept); edit access required. A canvas with a content key takes `{ content, baseRev }` instead: `{ v: 1, blocks: null, markdown }` sealed under its key; the backend applies it to the live document (if that fails, it stays a markdown reply that the next editor applies); 409 `CANVAS_REV_CONFLICT` when `baseRev` is not the stored `rev` |
| `POST /api/sdk/v3/canvases/upload` | Multipart `file` + `canvasId`, `width?`, `height?` → `{ attachmentId, fileName, fileSize, mimeType, thumbnailUrl }`; edit access required |
| `GET /api/sdk/v3/canvases/labels` | `?canvasIds` (comma-separated, ≤ 200) → `{ labels: { [canvasId]: Label[] } }` |
| `GET /api/sdk/v3/canvases/labels/suggestions` | `?query&offset&limit` → `{ labels, offset, limit }` |
| `POST /api/sdk/v3/canvases/:canvasId/labels` | `{ names }` → `{ labels }` |
| `POST /api/sdk/v3/canvases/:canvasId/labels/remove` | `{ labelIds }` → `{}` (POST: the product route is a DELETE with a body) |
| `PATCH /api/sdk/v3/tickets/:ticketId` | `{ assigneeId?, stage?, groupId?, title?, description?, priority?, status?, eta?, tags?, formFields? }` → `{ updated }`. Requires the `TICKETS` write grant and a ticket the caller can read in their workspace (404 otherwise) |
| `POST /api/sdk/v3/sub-tickets/link` | `{ ticketId, mappedTicketId, subTicketTitle? }` → `{ subTicketId, mappingId }`. Attaches the existing ticket `mappedTicketId` under `ticketId`, as the app's "Add existing sub-ticket" does: write access to the parent, read access to the child, manual boards only, no cycles, one parent per ticket (otherwise 409) |
| `POST /api/sdk/v3/sub-tickets/unlink` | `{ mappingId }` → empty `204`. Removes the link and its sub-ticket row; the child ticket itself is kept |

#### Desk metrics and desk report

Access is the controllers' own: channel membership, desk owner or channel
admin (guests keep trend-only reads on the two dashboard metrics routes), and
— on the dashboard routes — the desk's `metricsEnabled` preference. Filter
params are JSON-encoded string arrays, as the dashboard sends them.

| | |
|---|---|
| `GET /api/sdk/v3/channels/:channelId/metrics` | `?timeRange&dateBasis&assigneeIds&stageNames&priorities&userGroupIds&tagValues&aiCategories&customFieldKeys&customFieldPerKeyFilters` → `DeskMetricsResponse` (`timeRange` is `startMs_endMs`, ≤ 90 days, default last 7) |
| `GET /api/sdk/v3/desk-metrics/aggregate` | The same filters + `?channelIds` (comma-separated, ≤ 20) → `DeskMetricsAggregateResponse` (`perDesk`, `skipped`) |
| `GET /api/sdk/v3/desk-metrics/desks` | → `{ desks }`, trimmed to desks the caller manages |
| `GET /api/sdk/v3/desk-report/:channelId/latest` | → `{ report, canGenerate }`; `report` is null if none was ever generated |
| `GET /api/sdk/v3/desk-report/:channelId/view` | `?download=1` → the latest completed report as **`text/html`**, not JSON (passed through with the controller's `Content-Type`, `Content-Disposition` and CSP) |
| `POST /api/sdk/v3/desk-report/:channelId/generate` | → `{ started: true }`. **Starts an agent run**; owner / channel admin only. A refusal (run already in flight, no owner, agent not installed, report disabled) is `validation_failed` |
| `GET /api/sdk/v3/claw/desk-metrics/desks` | → `{ desks }` (the agent-facing mount) |
| `POST /api/sdk/v3/claw/desk-metrics/query` | `{ channelIds, timeRange?, lastDays?, metrics?, includeTickets?, customFieldBreakdown?, …filters }` → `DeskMetricsQueryResponse` (`desks`, `skipped`, `perDesk?`, `notes`). No `metricsEnabled` gate |

### Claw

Xyne Claw (`apps/xyne-claw-auth`) is a separate service. Two ways in:

**Relayed with the deployment's service credential**:

| | |
|---|---|
| `GET /api/sdk/v3/claw/agents` | Agents this caller can dispatch |
| `GET /api/sdk/v3/claw/runs/:sessionId` | Status and result of a run |

The SDK can't start a run: under encryption a run needs a passkey-approved
browser (or a scheduled job's delegation), and an SDK caller has neither.

**As the caller**:

| | |
|---|---|
| `* /api/sdk/v3/claw/api/<path>` | Claw's `/claw/api/v1/<path>`, if `claw/allowlist.ts` allows it |

How "as the caller" works: claw-auth never checks a Spaces JWT itself. It
forwards the request's `Cookie` to Spaces `/api/auth/me`, which reads
`xyne_last_workspace` and then `xyne_ws_<ws>_token`. `claw/session.ts` rebuilds
exactly that cookie from the JWT that just authenticated the SDK call (Bearer
first, then the workspace cookie). claw-auth sees the user's ordinary session:
it passes `requireAuth`, the cookie-only `requireUserAuth` and
`requireNoAccessToken`, and every Claw ACL runs as that user. No S2S key is
sent, and no identity header from the caller is forwarded. App guest tokens are
refused (`forbidden`).

The run stream calls `runClawAgentStream` (the Ask AI v2 path) with debugger
frames off, so it sends the dashboard's frames: `start`, `delta`,
`reasoning_delta`, `tool_invocation`, `plan`, `attachment`, `ui_flow`,
`complete`, `follow_ups`, `error`, a `ping` every 20 s, and `end` last. A caller
hanging up stops the upstream fetch, not the run.

The proxy is typed routes (`sdkApi.clawApi`): one per method and number of path
segments after `/claw/api` (up to 7), each relaying the request. They type the
address only: claw-auth owns the bodies and answers, and the allowlist decides
which Claw routes exist.

- **Allowlist, deny by default.** Allowed: the user-facing mounts (agents,
  subagents, skills, tools, memory, runs, run cancel/interrupt, agent-chat,
  scheduled jobs, KB, the caller's users/connections/OAuth, servers, settings,
  artifacts, artifact apps, design systems/shares, chain workflows, spaces,
  organizations (GET), daily brief, proactive inbox, sandbox (GET), digital twin,
  local harness devices, gateway registry, dashboard, research agent). Denied:
  every internal, webhook, pod-session, CLI, OAuth-callback and admin route,
  and admin-only routes inside allowed mounts. A denied route is `not_found`
  without reaching Claw.
- **Request:** method, path, query and body pass through. JSON and form bodies
  are re-encoded; anything else (multipart) is streamed unread. Only
  `content-type`, `content-length`, `accept` and the request id are forwarded.
- **Response:** Claw's 2xx JSON body verbatim (`{ success, data, ... }`; the SDK
  unwraps it). Event streams and binary bodies are piped as they arrive. Claw's
  4xx/5xx becomes the SDK envelope by status, with Claw's `code` as `reason`
  (409 `SLUG_TAKEN` is `validation_failed`, reason `SLUG_TAKEN`; a 503 is
  `internal`, retryable).

### Connectors

External data through the **viewer's own** claw-auth connection (Pulse, GitHub,
Grafana, …), relayed through Spaces by `clawConnectorsService`:

| | |
|---|---|
| `GET /api/sdk/v3/connectors` | Connectors the viewer can see → `{ connectors }` |
| `GET /api/sdk/v3/connectors/:type/tools` | The connector's tools, write ones flagged → `{ tools }` |
| `POST /api/sdk/v3/connectors/:type/call` | `{ tool, args? }` → `{ content }` (raw MCP text) |
| `POST /api/sdk/v3/connectors/:type/connect` | `{ returnTo? }` → `{ kind: 'oauth', authUrl }` or `{ kind: 'manual', settingsUrl }` |

- **Runs as the viewer.** claw-auth resolves the viewer's personal connection, or
  the org's shared one — never credentials pinned to an agent. The token stays in
  claw-auth; the app only ever sees the tool's output.
- **Read-only.** A write tool is refused with `403 forbidden`,
  `details: { connector, tool, reason: 'write_tool' }`.
- No connection yet is `409 not_connected`, `details: { connector }`; the app can
  call `connect` and open the returned `authUrl` (or send the user to
  `settingsUrl` for connectors set up with a credential form). `connect` is
  limited to 10 per minute per viewer (it can register an OAuth client with the
  provider); past that it is `429 rate_limited`.
- App calls get their own MCP session in claw-auth, never one an agent run
  opened, so an agent's pinned credential can't serve a viewer's call.
- Claw's own plumbing (`xyne-spaces`, `xyne-dashboard`, `xyne-spaces-app-tools`,
  `heisenberg`, `research-agent-mcp`) is never listed
  and reads as `404`.
- `:type` is the connector's `McpServer.type`, `/^[a-z0-9][a-z0-9_-]{0,63}$/`.
  A tool the connector does not advertise is a `400`.

---

## Errors

One envelope, from `handler.ts`, the only place a status code is written:

```json
{
  "error": {
    "code": "not_found",
    "message": "No such endpoint: GET /api/sdk/v3/nope",
    "request_id": "req_5f1e3610-a2f7-4d02-bd8b-4718ad9ebe8b",
    "retryable": false
  }
}
```

`code` is the stable field. Branch on it, never on `message`.
`details`, when present, is a list of `{ path, issue }` for a validation failure,
or a small object for a connector failure (see [Connectors](#connectors)).

**One code per status.** The mapping is total: every failure this API can
produce lands on exactly one of them.

| Code | Status | Retryable | Means |
|---|---|---|---|
| `validation_failed` | 400 | | Bad arguments, **or a business rule refused it** |
| `unauthenticated` | 401 | | Session missing, invalid, or expired |
| `forbidden` | 403 | | The Zero ACL said no |
| `not_found` | 404 | | No such endpoint, operation, or visible resource |
| `not_connected` | 409 | | The viewer has no usable connection for this connector |
| `rate_limited` | 429 | ✓ | Too many connector sign-ins started; wait, then retry |
| `internal` | 500 | ✓ | Everything else |
| `unavailable` | 503 | | A retired API version (`reason: api_version_retired`), or encryption not configured for a client-encrypted mutation (`reason: ENC_NOT_CONFIGURED`). Unlike `internal`, its `message` is kept |

This replaced a twelve-code vocabulary. Three of those codes had no producer
anywhere in the codebase, `rate_limited` described a limiter that does not
exist, and `retry_after_seconds` was declared, read, and never once set — so
callers were branching on distinctions the server could not actually make.
`not_connected` (409) and `rate_limited` (429, now backed by a real limiter on
connector `connect`) were added later, each with its own status. Adding a
code means adding a status; two failures that share a status
share a code and differ in `message`.

Three behaviours worth knowing:

- **5xx messages are replaced** with a generic string, so SQL and connection
  detail never reach a caller. The cause is in the call log, under the `request_id`.
- **4xx messages pass through verbatim**, and that is the point of routing
  business-rule failures to 400 rather than 500. The mutator catalog raises
  plain `Error`s at ~485 sites carrying genuine user-facing text ("Ticket not
  found"), and a caller can act on those. The cost is that an *unexpected*
  error is echoed too, since the mapping cannot tell them apart — give a new
  domain failure a typed error if its message should not be public.
- **An unknown operation id is a 404**, not a 400 — whether it is missing from
  `v1/mapper.ts` or names a catalog operation that no longer exists. Both are
  tagged before dispatch, so neither can be confused with an operation that ran
  and refused.

`X-Request-Id` is echoed on every response, and a caller-supplied one is honoured
so a retry chain can be correlated. It is the same id the app-wide request logger
stamps on every log line, so the `request_id` from an error envelope finds the
whole request in the logs: auth, the call log, and anything the mutator logged.

### The call log

`callLog` in `handler.ts` writes one `[sdk] call` line per request, when the
response finishes: info for 2xx/3xx, warn for 4xx, error for 5xx (with the
cause). It is the only error log this API writes.

```jsonc
{
  "requestId": "…",          // = X-Request-Id
  "userId": "…", "workspaceId": "…",
  "op": "messages.send",     // SDK operation id, or "GET /search" for a path-addressed route
  "kind": "mutator",         // query | mutator | direct | unknown
  "method": "POST", "path": "/api/sdk/v3/mutate",
  "status": 200, "code": null, "durationMs": 84
}
```

Every field comes from the server, never from a header a caller can set, and
bodies are never logged: arguments and results carry message text, emails and
ticket content. A request rejected before an operation resolves (failed auth,
unknown path) still gets a line, without `op`; a client that hangs up first is
logged as `499` with `aborted: true`. Device-flow sign-in (`/api/sdk/auth/sso`)
is mounted ahead of this router and is not in the call log. An address no route
serves gets the contract gate's `404 { error: 'Not found' }`, before the SDK API
sees it.

---

## How a request is served

### Reads

`query.ts` picks the pool and calls `runCatalogQuery` in `zero/server.ts` — the
same function the app's own query fallback uses. The chain is
`mustGetQuery` → `queryDef.fn` → `asQueryInternals` → compile ZQL to SQL →
execute → `conformToZeroShape`.

Because `queryDef.fn` is the real `defineQuery` wrapper, the per-table read ACL is
folded into the AST **before any SQL is generated**. There is no second
authorization path to keep in sync.

Reads go to the replica (`DATABASE_READ_REPLICA_POOL_URL`). In production, a
missing replica makes the API report `degraded` at `/health` and return
`internal` — it is a deployment fault the caller can do nothing about, so the
detail goes to the logs, not the response. Outside production it falls back to
the primary pool, so a local setup with no replica configured still works.

### Writes

`mutation.ts` calls `runCatalogMutation` in `zero/server.ts`, again the same
function the app's mutate fallback uses: `createMutators` →
`wrapTransactionWithACL` → `mustGetMutator` → `mutator.fn`, then the post-commit
drain — awaited tasks, async tasks, Vespa indexing jobs, and side-effect handlers
under a Prisma tenant context.

This sharing is not cosmetic. When the two were separate implementations they
drifted: the SDK's copy omitted the mutator name passed to
`wrapTransactionWithACL`. One call site makes that impossible.

### Direct

Every route in `direct.ts` runs a typed route with `callTyped`: its contract's checks,
its access checks, its controller and its answer check, exactly as when the route is
mounted. Where the app has the route, that is the product's own typed route (its
contract in `@xyne/spec` `api/`), so the SDK and the product cannot drift. An SDK
operation with no product route to share is one of the SDK API's own typed routes:
its contract in `@xyne/spec` `sdk-api/`, its controller in `sdk.controller.ts`, placed
in `sdk-routes.ts`. `mountSdkApi` registers those for `callTyped` but mounts them on
no router of the app, so each answers only here, behind `authenticateSdk`, the error
envelope and `SDK_API_ENABLED`.

The router is a dispatch router (`typedDispatchRouter`): a route is added with the
contract it serves, and its address (method and path under `/api/sdk/v3`) is
registered with the contract gate, so the gate lets through only the addresses a
route serves. The startup check (`checkNoExpressRoutes`) skips it as it skips the
typed routers, and fails startup when a contract it serves is not a mounted typed route.
The operation endpoints, `/encryption-rules` and the Claw relay are routes of it
too, each running its `sdkApi` typed route.
The route's own rate limit (`typedRateLimit`) and upload parsing (`typedUpload`) run
before the guards; a page, file or stream answer (the desk report, the Vespa schema) is
written as the typed route writes it, except a refusal, which becomes the error envelope.

A route may declare `query` and `body` schemas, which run before the contract's (with
the SDK's own error envelope), `mapQuery` / `mapBody` adjustments, `unwrap` into the
SDK's response shape, and `guards`, which run first and restate protection the
product route gets from somewhere that does not apply under `/api/sdk` — a URL-keyed
ACL, or nothing. A controller's `ContractError` becomes the SDK error for its status
(`controllerError`, its `code` kept as the reason); an `SdkApiError` thrown by an SDK
API controller reaches the caller as it is.

---

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `SDK_API_ENABLED` | `false` | Master switch. The router is not mounted when false |
| `DATABASE_READ_REPLICA_POOL_URL` | — | Where reads go. Required in production; outside it, falls back to the primary pool |
| `JWT_SECRET` | — | Signs and verifies session tokens. Already required by the app |

No dedicated signing key, no client registry, no callback URLs.

---

## Not implemented, deliberately

| | Why |
|---|---|
| **Rate limiting** | Planned for a later version. A half-kept control is worse than none |
| **Idempotency keys** | Removed with the OAuth surface. Retries are the caller's concern |
| **OAuth / scopes** | The Zero ACL is the authorization boundary; see above |
| **mTLS** | Removed from the SDK. Terminate client certificates at the gateway |

Rate limiting will need its own Redis keyspace when it lands.
`services/zeroRateLimiter` is not suitable: it is a fixed-window counter whose
buckets are shared with zero-cache traffic, so a user browsing the app would
spend their own API budget.

---

## Extending it

**A new Zero query or mutator** needs one entry in `v1/mapper.ts` to be
reachable, plus one in `v1/parser.ts` if its arguments need shaping. If it is
deliberately not exposed, list it in `v1/exclusions.json` with a written reason
instead. Nothing checks this automatically, so keep the two in step by hand.

`v1/exclusions.json` is the other half of `v1/mapper.ts`: between them they
partition the catalog, and every operation must be in exactly one. An entry
carries a reason from a fixed grammar —
`superseded-by:<name> | legacy-unused | internal | deferred:<why>` — so "not
exposed" is always a recorded decision rather than an omission. It is
**per-version**: it states what *this* version does not reach, so a new version
starts from a copy and shrinks as it exposes more.

It lives here rather than in the SDK because it names catalog operations. Shipping
it inside the published package would hand every consumer a list of internal
operation names and the reasons each is withheld — which is the opposite of what
the versioned surface is for.

**A new direct route** is one entry in `ROUTES` in `direct.ts`, naming the typed route
it runs (`typed: { contract }`): the product's own contract when the app has the route,
else a new one in `@xyne/spec` `sdk-api/` with its controller in `sdk.controller.ts` and
its place in `sdk-routes.ts`. There is no other kind of route here.

**Changing the error envelope** means `handler.ts` and `errors.ts` together,
and the SDK's `core/errors.ts` by hand: nothing checks that the two agree, so a
code or a search parameter changed here needs a matching SDK change.

**A breaking change to the surface** is what a new version is for. Retargeting an
existing id onto a different catalog operation is fine and needs no new version;
changing what an id *means* to a caller is not.
