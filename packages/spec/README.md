# @xyne/spec

Two folders:

| Folder | Holds | Who changes it |
|---|---|---|
| `src/contract/` | `api/` and `internal-api/` (every API route's contract), `mutators.ts` (every Zero mutator's contract), `composeTemplates.ts` (every compose template's name and inputs; builds are in `@xyne/transform`), `gateway-answers.ts`, and what they are built from: `enums.ts` and `types.ts` (schemas, types and constants, one section per area) | Everyone adding or changing a route or mutator |
| `src/core/` | `unreadable-string.ts`, `define.ts` (contract builders), `api-route.ts` (route builders), `extractors.ts` (fact names), `columns.ts` (unreadable column maps), `compose.ts` (`declareComposeTemplate`, compose types) | Rarely: the machinery |

Rules:

- `core/` imports nothing from `contract/`; the package imports nothing from the workspace (only `zod`).
  Every build runs `scripts/check-boundaries.mjs` first.
- Every new mutator or API route is defined in `contract/`. Something goes into `contract/enums.ts` or
  `contract/types.ts` only if a definition uses it; client-only code lives in `@xyne/shared`, stored
  formats in `@xyne/transform`.

`@xyne/shared` re-exports the parts clients use through `@xyne/spec/contract/<file>` subpaths.

Tests: `pnpm --filter @xyne/spec test` (builds, then `node --test test/*.test.mjs` on `dist`).
