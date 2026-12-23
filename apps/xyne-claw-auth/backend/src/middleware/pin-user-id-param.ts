import type { Request } from "express";

import { getRequesterId } from "./agent-acl.js";

/** The canonical Claw identity established by requireAuth. (Same header contract
 *  as agent-acl's getRequesterId — kept as a named alias for route files that
 *  import it from here.) */
export function getCanonicalRequesterId(req: Request): string | undefined {
  return getRequesterId(req);
}

/**
 * `requireAuth` derives both headers from a verified Spaces session (or a
 * trusted S2S request). Spaces callers still use their workspace membership ID
 * in URLs, while Claw persistence uses the canonical person ID. Treat these as
 * two representations of the same authenticated caller.
 */
export function matchesAuthenticatedUserId(req: Request, userId: string): boolean {
  const canonicalUserId = getCanonicalRequesterId(req);
  const spacesUserId = req.headers["x-spaces-user-id"];
  return userId === canonicalUserId
    || (typeof spacesUserId === "string" && !!spacesUserId && userId === spacesUserId);
}

/**
 * All ids the authenticated caller may own rows under: the canonical Claw id
 * (x-user-id) plus the current workspace's raw Spaces id (x-spaces-user-id),
 * both stamped by requireAuth from the verified session — i.e. already scoped
 * to the session's workspace context. User-owned tables can legitimately hold
 * either key (rows written before canonicalization, or via its raw fallback),
 * so reads of "my" data must accept the pair, never a single id.
 */
export function getRequesterAliases(req: Request): string[] {
  const ids = [req.headers["x-user-id"], req.headers["x-spaces-user-id"]]
    .filter((v): v is string => typeof v === "string" && !!v.trim())
    .map((v) => v.trim());
  return [...new Set(ids)];
}
