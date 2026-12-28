# @xyne/transform

The code that runs on the plaintext of sealed values: extractors (plaintext → facts) and compose
template builds (sealed parts → a new value). It never sees keys or ciphertext and does no I/O.
What the inputs and facts are is declared in `@xyne/spec`.

## Where it runs

- **Client encryption on** (prod): the encryption service decrypts, calls the backend's
  `/internal/content/{extract,extract-batch,compose-batch}` routes, which run this code, then
  encrypts the result.
- **Client encryption off** (the public repo alone): the backend runs it in-process.

The backend reaches it only through `apps/backend/src/services/encryption/` (`facts.ts`,
`sealedBuilder.ts`) and `api/internal/s2s.controller.ts`; the backend ESLint enforces this.

## Layout

| File / folder | Holds |
|---|---|
| `src/extract.ts` | Every extractor, `runExtractors`, `deriveFactsFromPlaintext`. Fact names and output types are in `@xyne/spec` `core/extractors.ts`. |
| `src/compose.ts` | Every compose template's build (`COMPOSE_BUILDERS`, keyed by template name) and `runComposeTemplate`. The declarations are in `@xyne/spec` `contract/composeTemplates.ts`. A declared template without a build, or a build without a declaration, is a compile error. |
| `src/utils/` | Every helper the two files above use (below). |
| `src/index.ts` | The package entry: extraction, compose, and the helpers the backend also calls. |

Nothing else lives at the top of `src/`.

### `src/utils/`

| Group | Files |
|---|---|
| Message text | `mentionParser.ts`, `messageContent.ts`, `customEmoji.ts`, `sanitize.ts`, `forwardedMessage.ts`, `unknownGroupMentions.ts` |
| Stored md formats | `activityMetadataParser.ts` (reactions, replies, anchors), `linkPreviewParser.ts`, `messageFrontmatter.ts` |
| Flow cards (FlowJSON) | `flowUI.ts` (types), `flowSchema.ts` (zod), `flowCardLabel.ts`, `slashCommandArtifact.ts`, `appCommandMessage.ts` |
| Slack messages | `slack/`: Block Kit → HTML, Block Kit → flow card, mrkdwn, mentions. Used by the bot message builds; the backend imports it as `@xyne/transform/slack`. |
| Email and calls | `mailMime.ts`, `callInvitation.ts`, `callInvitationIcs.ts` |
| AI prompts | `llmPromptText.ts` |
| Brain files | `brain/`: reads a decrypted Brain page, source or task into its index data. The transformer runs it for `/extract-file` and imports it as `@xyne/transform/utils/brain/*`; it is not in the package entry. A copy of `@xyne/brain-core`'s reading code: `test/brain-read.test.mjs` fails when the two differ. |
| Small helpers | `heic.ts`, `sdlc.ts`, `formEntityValueColumns.ts`, `json.ts` |
| Compose only | `composeHelpers.ts` (pieces several builds share) |

Every file here is used by `extract.ts` or `compose.ts`, directly or through another util,
except `brain/`, which the transformer runs itself. A helper
nothing here uses belongs in `@xyne/shared` or the backend instead.

## Where new code goes

| Adding | Goes in |
|---|---|
| An extractor | name and output type in `@xyne/spec` `core/extractors.ts`, code in `src/extract.ts` |
| A compose template | declaration in `@xyne/spec` `contract/composeTemplates.ts`, build in `src/compose.ts` |
| A helper for one of them | `src/utils/<name>.ts` (a group of related files gets a folder, as `slack/` does) |

## Rules

- Imports only `@xyne/spec` and third-party libraries. Every build runs `scripts/check-boundaries.mjs` first.
- Pure: same inputs, same output. No keys, ciphertext, HTTP, database or environment.
  One exception: `livekitToken` and `livekitWebhook` are given our plain LiveKit API key pair, to sign and check with.
- Never opens an UnreadableString: no door (`openFor*`) is used here
  (`scripts/validate-unreadable-boundaries.sh`). The compose runner gets the unreadable inputs as
  plain strings, opened by the backend at its door before they arrive.
- `@xyne/shared` (client code) may import only `@xyne/transform/utils/*`, never the root (its
  ESLint). `"sideEffects": false` lets bundlers drop what is not used.

Tests: `pnpm --filter @xyne/transform test` (builds, then `node --test test/*.test.mjs` on `dist`).
