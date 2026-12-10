/**
 * Spaces Knowledge Base helpers — pull a user's accessible collection tree
 * from spaces backend (/api/collections/accessible) and validate payloads.
 *
 * Used by:
 *   - routes/knowledge-base.ts  → frontend KB picker
 *   - routes/agents.ts          → validation on POST/PATCH knowledgeBase[]
 *   - apps/xyne-claw-mcp-service/src/servers/xyne-spaces-tools.ts → runtime access checks in KB tools
 */

import { spacesFetch, type SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { errMsg } from "./errors.js";
import { resolveSpacesAccess, type SpacesAccess } from "../surfaces/spaces/user-auth.js";
import { createLogger } from "../logger.js";

const log = createLogger("spaces-kb");

export interface KbFile {
  id: string;
  name: string;
  itemType: "file";
  fileId: string;
  ingestionStatus: string;
  createdAt: string;
  updatedAt: string;
}

export interface KbCollectionNode {
  id: string;
  name: string;
  description: string | null;
  isPrivate: boolean;
  ownerId: string;
  scopeType: string;
  scopeId: string;
  parentId: string | null;
  rootCollectionId: string | null;
  effectiveRole: "OWNER" | "EDITOR" | "VIEWER";
  /** Channel display name when scopeType='CHANNEL' (root nodes only). */
  channelName?: string;
  /** Project id of the channel that owns this collection (root nodes only). */
  projectId?: string;
  /** Project display name (root nodes only). */
  projectName?: string;
  children?: KbCollectionNode[];
  items?: KbFile[];
}

/**
 * Fetch the accessible KB tree from spaces backend: the user's, with their
 * forwarded cookie (/api/collections/accessible), or the agent bot's, with its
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
    /** How to reach Spaces: the user's forwarded cookie (browser request) or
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
 * Index a KB tree as two sets:
 *  - `collections` — every collection (and sub-folder) id the user can see
 *  - `files`       — every file (collection_item) id the user can see
 *
 * Used to validate write payloads ("does the requester actually have access to
 * the resources they're trying to attach to this agent?") and to enforce
 * MCP-tool-time access ("does the calling user still have access to this id?").
 */
export function indexKbTree(tree: KbCollectionNode[]): { collections: Set<string>; files: Set<string> } {
  const collections = new Set<string>();
  const files = new Set<string>();

  function visit(n: KbCollectionNode): void {
    collections.add(n.id);
    for (const f of n.items ?? []) files.add(f.id);
    for (const c of n.children ?? []) visit(c);
  }
  for (const root of tree) visit(root);
  return { collections, files };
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
