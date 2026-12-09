// Legacy Express routes in xyne-spaces-private's own files (its backfill routes, …): no contract in
// @xyne/spec. This public copy is empty; the private repo ships its own, which replaces it in the
// combined build. Same rules as LEGACY_ROUTES (legacyRoutes.list.ts): `<file> <METHOD> <path>`, once per
// registration, and it only shrinks. Read by scripts/validate-api-contracts.mjs and legacyRoutes.ts.
export const PRIVATE_LEGACY_ROUTES: readonly string[] = [];
