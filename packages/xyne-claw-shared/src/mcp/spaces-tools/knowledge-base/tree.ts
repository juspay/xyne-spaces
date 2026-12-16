/**
 * The Knowledge Base tree as Spaces answers it: collections, sub-folders and files, with the
 * caller's role. claw-auth reads it for the KB picker and grant checks (lib/spaces-kb.ts); the
 * KB tools read the agent's own (fetchAgentKbTree) for every call.
 */
import { spacesFetch } from "../../xyne-spaces-client.js";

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
 * Everything the agent's bot can read, files included (/api/collections/claw/accessible, the
 * agent's token from the call's environment). Null when Spaces refuses or fails.
 */
export async function fetchAgentKbTree(): Promise<KbCollectionNode[] | null> {
  try {
    const raw = (await spacesFetch("/api/collections/claw/accessible?includeItems=1", { method: "GET" })) as { collections?: KbCollectionNode[] } | null;
    return raw?.collections ?? [];
  } catch {
    return null;
  }
}
