/**
 * Tool permissions when the seed (prisma/seed.ts) runs again over an existing agent: the code's,
 * unless the stored one is stricter.
 */
const STRICTNESS = ["allow", "ask", "deny"];

/** The stricter of the two; the code's when they are equal or the stored one isn't a known value. */
export function seededPermission(code: string, stored: unknown): string {
  return typeof stored === "string" && STRICTNESS.indexOf(stored) > STRICTNESS.indexOf(code) ? stored : code;
}

function permissionsOf(config: unknown): Record<string, unknown> {
  const permissions = (config as { toolPermissions?: unknown } | null | undefined)?.toolPermissions;
  return permissions && typeof permissions === "object" && !Array.isArray(permissions) ? (permissions as Record<string, unknown>) : {};
}

/** The code's config with the stored config's stricter tool permissions. A tool the code doesn't list is "allow", as in a run. */
export function seededConfig<T extends object>(code: T, stored: unknown): T {
  const toolPermissions = { ...permissionsOf(code) } as Record<string, string>;
  for (const [tool, permission] of Object.entries(permissionsOf(stored))) {
    const fromCode = toolPermissions[tool] ?? "allow";
    const kept = seededPermission(fromCode, permission);
    if (kept !== fromCode) toolPermissions[tool] = kept;
  }
  return Object.keys(toolPermissions).length > 0 ? { ...code, toolPermissions } : code;
}
