# @xyne/spec

What comes into the backend, and which parts of it are unreadable. Definitions only: no code that
reads a value, no I/O. The code that runs on the plaintext is in `@xyne/transform`.

## Layout

| Folder | File | Holds |
|---|---|---|
| `src/contract/` | `api/` | Every public API route (`/api/...`), called by the clients (dashboard, mobile, electron, SDK/CLI). One folder per URL segment. |
| | `internal-api/` | Every internal route (`/internal/...`), called only by our own services inside the cluster, with service logins. |
| | `sdk-api/` | The SDK API's own routes (`/api/sdk/v3/...`): SDK operations with no product route to share. Reached only through the SDK API (its login and error envelope); a product route the SDK also serves keeps its contract in `api/`. |
| | `mutators.ts` | Every Zero mutator's contract. |
| | `composeTemplates.ts` | Every compose template's declaration (name and inputs). The builds are in `@xyne/transform` `src/compose.ts`. |
| | `gateway-answers.ts` | Replies from outside services (calendar, Slack, mail, LLMs) that come back through the egress gateway: what is unreadable and which facts the backend gets. |
| | `enums.ts`, `types.ts` | Only the enums, schemas, types and constants the definitions above use (`types.ts` has one section per area). |
| `src/core/` | `unreadable-string.ts` | `UnreadableString`, `unreadableString()`, and the five doors that open one (`reveal()` stays private). |
| | `define.ts` | `defineRequestContract()`: a zod schema plus the facts wanted from each unreadable field. |
| | `api-route.ts` | The route builders (`route()`, `defineAuth()`, ...). |
| | `extractors.ts` | Fact names, output types, `derive.<fact>`. The extractor code is in `@xyne/transform` `src/extract.ts`. |
| | `columns.ts` | Sealed database columns: `UNREADABLE_COLUMNS` (Zero), `SEALED_COLUMNS` (Prisma), `*_ON_ROW`. |
| | `compose.ts` | `declareComposeTemplate()` and the compose types. |

`contract/` is what people change. `core/` is the machinery and rarely changes.

## Where new code goes

| Adding | Goes in |
|---|---|
| An API route | `contract/api/<segment>/index.ts` |
| An internal service route | `contract/internal-api/<segment>/index.ts` |
| An SDK operation with no product route | `contract/sdk-api/<segment>/index.ts` (the backend's controller in `api/sdk/sdk.controller.ts`, served from `api/sdk/direct.ts`) |
| A Zero mutator | `contract/mutators.ts` |
| A compose template | declaration in `contract/composeTemplates.ts`, build in `@xyne/transform` `src/compose.ts` |
| A reply from an outside service | `contract/gateway-answers.ts` |
| An extractor (fact) | name and output type in `core/extractors.ts`, code in `@xyne/transform` `src/extract.ts` |
| A sealed column | `core/columns.ts` |
| An enum or type a definition uses | `contract/enums.ts` / `contract/types.ts` |
| An enum, type or helper only clients use | `@xyne/shared`, not here |
| A stored format, parser or other helper | `@xyne/transform` `src/utils/`, not here |

## Rules

- Imports nothing from the workspace, only `zod`. Every build runs `scripts/check-boundaries.mjs` first.
- `core/` imports nothing from `contract/`.
- Something goes into `contract/enums.ts` or `contract/types.ts` only if a definition uses it.
- `reveal()` is private to `core/unreadable-string.ts`. A value is opened only through one of the
  five doors exported there: `openForZeroWrite`, `openForPrismaWrite` (database writes),
  `openForClient` (the answer to the client), `openForEncryptionService` (compose, facts),
  `openForEgress` (requests to other services). `scripts/validate-unreadable-boundaries.sh` fixes
  which backend files may use each door; transform and shared use none.
- `@xyne/shared` re-exports what the clients use through `@xyne/spec/contract/<file>` subpaths, so
  their old import paths keep working.

Tests: `pnpm --filter @xyne/spec test` (builds, then `node --test test/*.test.mjs` on `dist`).
