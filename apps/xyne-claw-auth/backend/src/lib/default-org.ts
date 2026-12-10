/** The org name existing deployments already hold their users in. */
export const LEGACY_DEFAULT_ORG_NAME = "Juspay";

/**
 * The org the seed creates and every new user joins. A client stack names its
 * own (CLAW_DEFAULT_ORG_NAME). Unset keeps "Juspay".
 */
export const DEFAULT_ORG_NAME = (process.env["CLAW_DEFAULT_ORG_NAME"] ?? "").trim() || LEGACY_DEFAULT_ORG_NAME;

/** The two organization calls the rename needs (both Prisma clients satisfy it). */
export interface OrgStore {
  organization: {
    findUnique(args: { where: { name: string }; select: { id: true } }): Promise<{ id: string } | null>;
    updateMany(args: { where: { name: string }; data: { name: string } }): Promise<{ count: number }>;
  };
}

/**
 * A stack that names its own org keeps the users it already has: the existing
 * "Juspay" org is renamed to that name, once, instead of a second org being made.
 * Does nothing when the name is unchanged or an org already has the new name.
 */
export async function renameLegacyDefaultOrg(
  db: OrgStore,
  name: string = DEFAULT_ORG_NAME,
): Promise<boolean> {
  if (name === LEGACY_DEFAULT_ORG_NAME) return false;
  const existing = await db.organization.findUnique({ where: { name }, select: { id: true } });
  if (existing) return false;
  const { count } = await db.organization.updateMany({
    where: { name: LEGACY_DEFAULT_ORG_NAME },
    data: { name },
  });
  return count > 0;
}
