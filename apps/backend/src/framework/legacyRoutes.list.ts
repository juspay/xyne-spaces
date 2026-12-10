// Legacy Express routes: no contract in @xyne/spec. This list only shrinks: a new route is a typed
// route (its contract in packages/spec/src/contract/api/, its controller through controller(api.<route>, ...)).
// Migrated or deleted a route? Remove its line. Written by scripts/validate-api-contracts.mjs --write;
// checked at commit and in CI (that script) and at startup (legacyRoutes.ts). Owned in .github/CODEOWNERS.
export const LEGACY_ROUTES: readonly string[] = [
  'apps/backend/src/app.ts USE /api/v1',
];
