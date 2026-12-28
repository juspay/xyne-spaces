/**
 * Spaces Knowledge Base helpers — pull a user's accessible collection tree
 * from spaces backend (/api/collections/accessible) and validate payloads.
 *
 * Used by:
 *   - routes/knowledge-base.ts  → frontend KB picker
 *   - routes/agents.ts          → validation on POST/PATCH knowledgeBase[]
 *
 * The KB tools themselves run in the MCP service (xyne-claw-shared spaces-tools/knowledge-base).
 */

import { spacesFetch, type SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { indexKbTree, type KbCollectionNode } from "xyne-claw-shared/mcp/spaces-tools/knowledge-base/tree";
import { errMsg } from "./errors.js";
import { resolveSpacesAccess, type SpacesAccess } from "../surfaces/spaces/user-auth.js";
import { createLogger } from "../logger.js";

const log = createLogger("spaces-kb");

/**
 * Fetch the accessible KB tree from spaces backend: the user's, with their
 * Claw session token (/api/collections/accessible), or the agent bot's, with its
 * app token (/api/collections/claw/accessible). When `includeItems` is true,
 * every root collection is expanded with its full sub-folder + file tree (one
 * DB pass on the spaces side). Returns null when there is no Spaces auth (see
 * `access`) or the call fails.
 */
export async function fetchAccessibleKb(
  userId: string,
  options: {
    includeItems?: boolean;
    scopeType?: string;
    scopeId?: string;
    workspaceHint?: string | null | undefined;
    /** How to reach Spaces: the user's Claw session token (browser request) or
     *  the run's agent acting for the user. Neither → null (no auth). */
    access?: SpacesAccess;
    /** Already-resolved Spaces auth (skips `access`). */
    auth?: SpacesAuthContext;
  } = {},
): Promise<KbCollectionNode[] | null> {
  const auth = options.auth ?? (await resolveSpacesAccess(userId, options.workspaceHint, options.access ?? {}, "agent-chat"));
  if (!auth) return null;

  const qs = new URLSearchParams();
  if (options.includeItems) qs.set("includeItems", "1");
  if (options.scopeType) qs.set("scopeType", options.scopeType);
  if (options.scopeId) qs.set("scopeId", options.scopeId);

  // Spaces' /api/collections/accessible takes only a user's session; an agent's
  // app token reads the same tree, as its bot, on the /claw copy.
  const path = auth.agentToken ? "/api/collections/claw/accessible" : "/api/collections/accessible";
  try {
    const raw = (await spacesFetch(
      `${path}${qs.toString() ? `?${qs}` : ""}`,
      { method: "GET" },
      auth,
    )) as { success?: boolean; collections?: KbCollectionNode[] } | null;
    return raw?.collections ?? [];
  } catch (err) {
    log.warn(`[fetchAccessibleKb] failed userId=${userId} err=${errMsg(err)}`);
    return null;
  }
}

/**
 * Filter a candidate KB grant list to ONLY those the user can actually access.
 * Returns the filtered list AND the rejected entries (for error reporting).
 *
 * Soft-fails to the empty list when the spaces session is unavailable — the
 * tool-layer check is the hard gate; this validation is a defensive pre-write
 * to keep the DB clean and surface "you can't pick this" early.
 */
export async function validateKbGrants(
  userId: string,
  grants: Array<{ collectionId: string; fileId?: string | null }>,
  access: SpacesAccess = {},
  workspaceHint?: string | null,
): Promise<{
  accepted: Array<{ collectionId: string; fileId: string | null }>;
  rejected: Array<{ collectionId: string; fileId: string | null; reason: string }>;
}> {
  if (grants.length === 0) return { accepted: [], rejected: [] };

  const tree = await fetchAccessibleKb(userId, { includeItems: true, access, workspaceHint });
  if (!tree) {
    // No session → can't validate. Reject the whole batch rather than
    // silently accepting unverifiable ids.
    return {
      accepted: [],
      rejected: grants.map(g => ({ collectionId: g.collectionId, fileId: g.fileId ?? null, reason: "no-spaces-session" })),
    };
  }

  const { collections, files } = indexKbTree(tree);
  const accepted: Array<{ collectionId: string; fileId: string | null }> = [];
  const rejected: Array<{ collectionId: string; fileId: string | null; reason: string }> = [];

  for (const g of grants) {
    const fileId = g.fileId ?? null;
    if (!collections.has(g.collectionId)) {
      rejected.push({ collectionId: g.collectionId, fileId, reason: "collection-not-accessible" });
      continue;
    }
    if (fileId !== null && !files.has(fileId)) {
      rejected.push({ collectionId: g.collectionId, fileId, reason: "file-not-accessible" });
      continue;
    }
    accepted.push({ collectionId: g.collectionId, fileId });
  }
  return { accepted, rejected };
}
