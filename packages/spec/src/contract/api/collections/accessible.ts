import { unreadableString, type UnreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// ── The knowledge-base tree a caller can read: GET /collections/accessible and Claw's copy ──

const dateish = z.union([z.date(), z.string()]);

const accessibleItem = z.object({
  id: z.string(),
  name: z.string(),
  itemType: z.literal('file'),
  fileId: z.string(),
  ingestionStatus: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
});

export type AccessibleNode = {
  id: string;
  name: string;
  description: UnreadableString | null;
  isPrivate: boolean;
  ownerId: string;
  scopeType: string;
  scopeId: string;
  parentId: string | null;
  rootCollectionId: string | null;
  effectiveRole: string;
  channelName?: string;
  projectId?: string;
  projectName?: string;
  children?: AccessibleNode[];
  items?: z.infer<typeof accessibleItem>[];
};

/**
 * A root collection (or, with includeItems, a sub-folder) the caller can access. A plain object,
 * not z.lazy, so the response boundary finds the sealed `description` (it does not look into
 * z.lazy); only `children` recurse.
 */
const accessibleNode: z.ZodType<AccessibleNode, unknown> = z.object({
  id: z.string(),
  name: z.string(),
  description: unreadableString().nullable(),
  isPrivate: z.boolean(),
  ownerId: z.string(),
  scopeType: z.string(),
  scopeId: z.string(),
  parentId: z.string().nullable(),
  rootCollectionId: z.string().nullable(),
  effectiveRole: z.string(),
  channelName: z.string().optional(),
  projectId: z.string().optional(),
  projectName: z.string().optional(),
  children: z.array(z.lazy(() => accessibleNode)).optional(),
  items: z.array(accessibleItem).optional(),
});

/** `includeItems=1|true` adds the folder/file trees. */
export const accessibleQuery = z.object({
  includeItems: z.unknown().optional(),
  scopeType: z.unknown().optional(),
  scopeId: z.unknown().optional(),
});

/** The root collections the caller can access. */
export const accessibleAnswer = z.object({ success: z.literal(true), collections: z.array(accessibleNode) });
