# @xyne/transform

Plaintext logic for encrypted fields. Three places:

| File / folder | Holds |
|---|---|
| `src/compose.ts` | Every compose template's build, in one object (`COMPOSE_BUILDERS`, keyed by template name), and `runComposeTemplate`. The declarations (name, inputs) are in `@xyne/spec` (`contract/composeTemplates.ts`); a declared template without a build, or a build without a declaration, is a compile error |
| `src/extract.ts` | Every extractor (plaintext → facts), `runExtractors`, `deriveFactsFromPlaintext`. Fact names and output types are in `@xyne/spec` (`core/extractors.ts`) |
| `src/utils/` | Every helper: the stored formats (forwarded message, activity metadata, slash artifact, link preview, flow JSON, …), Slack Block Kit / mrkdwn parsing (`utils/slack/`), mail MIME, emoji, mentions, `composeHelpers.ts` (helpers only the builds use) |

To debug a template: its inputs in `@xyne/spec` `contract/composeTemplates.ts`, its build in `src/compose.ts`.

Rules:

- Imports only `@xyne/spec` (and third-party libraries). Every build runs `scripts/check-boundaries.mjs` first.
- Never sees keys, ciphertext, HTTP or the database. The encryption service decrypts, calls this code on
  the plaintext (through the backend's `/internal/content/*` routes), and encrypts the result.
- The backend calls extraction and compose only through `apps/backend/src/services/encryption/`
  (`facts.ts`, `compose.ts`) and the `/internal/content/*` routes; its ESLint enforces it.
- `@xyne/shared` (client code) may import only `@xyne/transform/utils/*`, never the root (ESLint).
  `"sideEffects": false` lets bundlers drop what is not used.

Tests: `pnpm --filter @xyne/transform test` (builds, then `node --test test/*.test.mjs` on `dist`).
