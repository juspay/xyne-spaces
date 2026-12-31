import type { DbTag } from '@/database/db';
import { ActivityClassification, AttachmentEntityType, CanvasRole, SDLC_TRACK_FLAT_RELATION, TagMethod } from '@xyne/shared';
import { api, type RouteResponse, type UnreadableString } from '@xyne/spec';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import { ContractError, controller } from '@/framework/api';
import { DatabaseClient } from '@/database/client';
import { checkMentionedUserCanvasAccess } from '@/bypassAcl/workspace/api';
import { fileTrackItemsTx } from '@/bypassAcl/transactions/sdlcTrackItemFiling';
import { tagRepository } from '@/database/repositories/tagRepository';
import { MessageAttachmentRepository } from '@/database/repositories/messageAttachmentRepository';
import { newConnectId, ConnectEntityType } from '@/database/connectGroup';
import { canvasAuthService } from '@/services/canvasAuthService';
import { notificationService } from '@/services/notificationService';
import { slackService } from '@/services/slackService';
import { activityService } from '@/services/activity/activityService';
import { convertMarkdownToBlockNote, getCanvasUrl } from '@/services/canvasService';
import type { AuthenticatedUser } from '@/types/express';
import { getGroupMembersForNotification } from '@/utils/mentionUtils';
import { getSlackRecipientEmails } from '@/utils/notificationHelper';
import { cleanupProxiedFile } from '@/utils/attachmentUtils';
import { enqueueRenditions, uploadFiles } from '@/services/fileUploadService';
import { config } from '@/config/env';
import { keyNewCanvas, readCanvasContent, writeCanvasContent } from '@/utils/canvasContentWriter';
import { logger } from '@/utils/logger';
import { uploadSingle } from '@/middleware/upload';
import { isCanvasContentKeyed } from '@xyne/shared/zero/mutators';
import { isEncryptedBlob } from '@xyne/crypto/canvasBlob';
import { readCanvasVersionContent, saveCanvasVersion } from '@/services/canvasVersions';

// ─── Canvas labels ──────────────────────────────────────────────────────────

const CANVAS_LABEL_SOURCE_TYPE = 'canvas';
const CANVAS_LABEL_CATEGORY = 'generic';
const MAX_CANVAS_LABEL_BULK_IDS = 200;
// Shared cap for both add (names) and remove (labelIds): how many labels one
// request can mutate at once.
const MAX_CANVAS_LABELS_PER_REQUEST = 20;
const DEFAULT_CANVAS_LABEL_SUGGESTIONS_LIMIT = 50;
const MAX_CANVAS_LABEL_SUGGESTIONS_LIMIT = 100;

const CanvasLabelBodySchema = z.object({
  // Canvas labels are freeform user labels, unlike configured desk tags.
  names: z.array(z.string().min(1).max(64)).min(1).max(MAX_CANVAS_LABELS_PER_REQUEST),
});

const CanvasLabelIdsBodySchema = z.object({
  labelIds: z.array(z.string().min(1)).min(1).max(MAX_CANVAS_LABELS_PER_REQUEST),
});

const normalizeCanvasLabelName = (name: string): string => name.trim().replace(/\s+/g, ' ');

const normalizeCanvasLabelKey = (name: string): string => normalizeCanvasLabelName(name).toLowerCase();

const parseCanvasIds = (value: unknown): string[] => {
  if (typeof value !== 'string') {
    return [];
  }

  return Array.from(
    new Set(
      value
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    )
  ).slice(0, MAX_CANVAS_LABEL_BULK_IDS);
};

const parseNonNegativeIntParam = (value: unknown, fallback: number): number => {
  if (typeof value !== 'string') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
};

const isUniqueConstraintError = (error: unknown): boolean => {
  if (error && typeof error === 'object') {
    const { code, cause } = error as { code?: unknown; cause?: unknown };
    if (code === 'P2002' || code === '23505' || code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return true;
    }
    if (cause && cause !== error && isUniqueConstraintError(cause)) {
      return true;
    }
  }

  const message = error instanceof Error ? error.message : String(error);
  return /unique|constraint|duplicate/i.test(message);
};

const toCanvasLabelResponse = (row: DbTag) => ({
  id: row.id,
  canvasId: row.sourceId,
  name: row.tag,
  createdAt: row.createdAt.getTime(),
});

/** Anything not already a refusal: logged, then the route's 500 with `fallback`. */
function canvasFailure(error: unknown, logMessage: string, fallback: Record<string, string> & { error: string }): ContractError {
  if (error instanceof ContractError) return error;
  logger.error(logMessage, error);
  return new ContractError(500, fallback);
}

/**
 * The canvas's canonical id, when the caller can view it (or edit it, with `requireEditAccess`)
 * and it is in the caller's workspace. Refuses 401, 404 (not found or another workspace) or 403.
 */
async function assertCanvasAccess(user: AuthenticatedUser | undefined, canvasId: string, requireEditAccess = false): Promise<string> {
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId || !workspaceId) {
    throw new ContractError(401, { error: 'Unauthorized' });
  }

  const auth = await canvasAuthService.checkCanvasAccess(canvasId, userId);
  if (!auth.canvas?.id) {
    throw new ContractError(404, { error: 'Canvas not found' });
  }

  const prisma = DatabaseClient.getInstance();
  const canvas = await prisma.canvas.findUnique({
    where: { id: auth.canvas.id },
    select: { id: true, workspaceId: true },
  });

  if (!canvas || canvas.workspaceId !== workspaceId) {
    throw new ContractError(404, { error: 'Canvas not found' });
  }

  const hasAccess = requireEditAccess ? auth.canEdit : auth.canView;
  if (!hasAccess) {
    throw new ContractError(403, { error: 'Permission denied' });
  }

  return canvas.id;
}

/** GET and POST /canvas/labels/suggestions (and Claw's /canvas/claw/labels/suggestions) */
export async function suggestCanvasLabels(user: AuthenticatedUser | undefined, input: { query?: unknown; offset?: unknown; limit?: unknown }): Promise<RouteResponse<typeof api.canvas.labelSuggestions>> {
  try {
    const workspaceId = user?.workspaceId;
    if (!workspaceId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    const query = typeof input.query === 'string' ? normalizeCanvasLabelKey(input.query) : '';
    const offset = parseNonNegativeIntParam(input.offset, 0);
    const limit = Math.min(
      parseNonNegativeIntParam(input.limit, DEFAULT_CANVAS_LABEL_SUGGESTIONS_LIMIT),
      MAX_CANVAS_LABEL_SUGGESTIONS_LIMIT
    );

    const rows = await tagRepository.distinctTagsByCategory(
      workspaceId,
      CANVAS_LABEL_SOURCE_TYPE,
      CANVAS_LABEL_CATEGORY,
      query || undefined,
      { skip: offset, take: limit }
    );

    const seen = new Set<string>();
    const labels: string[] = [];
    for (const labelName of rows) {
      const key = normalizeCanvasLabelKey(labelName);
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      labels.push(labelName);
    }

    return { labels, offset, limit };
  } catch (error) {
    throw canvasFailure(error, '[CANVAS-LABELS] Failed to fetch label suggestions:', {
      error: 'Failed to fetch canvas label suggestions',
    });
  }
}

export const canvasLabelSuggestions = controller(api.canvas.labelSuggestions, async ({ query, user }) => suggestCanvasLabels(user, query));

export const canvasLabelSuggestionsByBody = controller(api.canvas.labelSuggestionsByBody, async ({ body, user }) => suggestCanvasLabels(user, body));

/** GET /canvas/labels?canvasIds=a,b: labels of the canvases the caller can view, keyed by the id asked for. */
export async function labelsOfCanvases(user: AuthenticatedUser | undefined, query: { canvasIds?: unknown }): Promise<RouteResponse<typeof api.canvas.labels>> {
  try {
    const userId = user?.id;
    const workspaceId = user?.workspaceId;
    if (!userId || !workspaceId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    const requestedCanvasIds = parseCanvasIds(query.canvasIds);
    if (requestedCanvasIds.length === 0) {
      throw new ContractError(400, { error: 'canvasIds query param is required' });
    }

    // Keyed by a Map, not a plain object: requestedCanvasId is untrusted user
    // input (from the canvasIds query param), and writing it as a dynamic
    // object property (obj[requestedCanvasId] = ...) goes through the
    // Object.prototype.__proto__ setter for that exact key, allowing
    // prototype pollution (CodeQL js/remote-property-injection). Map keys
    // have no such special-cased property.
    const labelsByCanvasId = new Map<string, ReturnType<typeof toCanvasLabelResponse>[]>(
      requestedCanvasIds.map((canvasId) => [canvasId, []])
    );

    const canonicalToRequested = new Map<string, string[]>();

    // This query is doing two jobs at once, and both are required - there's no
    // Tag-table-only shortcut here:
    //
    // 1. ID resolution. `requestedCanvasIds` can contain either a canonical
    //    canvas id, or a legacy `viewAccessId`/`editAccessId` share-link id
    //    (old chat message URLs, y-sweet client cache, bookmarks predating the
    //    canonical-id migration - see canvasAuthService.checkCanvasAccess for
    //    the same fallback on the single-canvas path). `tags.sourceId` is
    //    always the canonical id, so if a legacy id isn't resolved to its
    //    canonical id first, the later `tagRepository` lookup finds nothing
    //    and labels silently vanish for that canvas. Example: user opens an
    //    old shared link `/canvas/<viewAccessId>`; without this OR-match, that
    //    id never maps to a canvas row and every label lookup for it 404s in
    //    practice even though the canvas and its labels both exist.
    //
    // 2. Permission data. Whether the user canView/canEdit a canvas depends on
    //    `createdBy`, `visibility`, `channelId`, `projectId` - none of which
    //    exist on the Tag row (which only stores `sourceId` = canvas id).
    //    `canvasParticipant` alone can't answer "is this canvas public" or
    //    "what channel does it belong to" either - only the `canvas` table has
    //    these columns, so an access decision requires reading them from here
    //    regardless of how the id was resolved.
    const prisma = DatabaseClient.getInstance();
    const canvases = await prisma.canvas.findMany({
      where: {
        OR: [
          { id: { in: requestedCanvasIds } },
          { viewAccessId: { in: requestedCanvasIds } },
          { editAccessId: { in: requestedCanvasIds } },
        ],
      },
      select: {
        id: true,
        createdBy: true,
        visibility: true,
        channelId: true,
        folderId: true,
        projectId: true,
        workspaceId: true,
        viewAccessId: true,
        editAccessId: true,
      },
    });

    // Map any identifier (id, viewAccessId, editAccessId) -> canonical id
    const anyToCanonical = new Map<string, string>();
    for (const c of canvases) {
      anyToCanonical.set(c.id, c.id);
      if (c.viewAccessId) anyToCanonical.set(c.viewAccessId, c.id);
      if (c.editAccessId) anyToCanonical.set(c.editAccessId, c.id);
    }

    // Build candidate canonical IDs filtered by workspace and request mapping
    const candidateCanonicalIds: string[] = [];
    for (const requestedCanvasId of requestedCanvasIds) {
      const canonical = anyToCanonical.get(requestedCanvasId);
      if (!canonical) continue;
      const canvasRow = canvases.find((x) => x.id === canonical);
      if (!canvasRow || canvasRow.workspaceId !== workspaceId) continue;
      if (!candidateCanonicalIds.includes(canonical)) candidateCanonicalIds.push(canonical);
      const requestedIds = canonicalToRequested.get(canonical) ?? [];
      requestedIds.push(requestedCanvasId);
      canonicalToRequested.set(canonical, requestedIds);
    }

    // Now perform access checks in-memory for the candidate canonical IDs.
    const candidateIds = candidateCanonicalIds;
    if (candidateIds.length === 0) {
      return { labels: Object.fromEntries(labelsByCanvasId) };
    }

    // Fetch user role and group memberships (constant number of queries)
    const userRow = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const workspaceRole = userRow?.role;

    const groupMappings = await prisma.userGroupMapping.findMany({
      where: { userId },
      select: { userGroupId: true },
    });
    const groupIds = groupMappings.map((m) => m.userGroupId);

    // Participants for the canvases: user-specific and group-specific
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const participantWhere: any = { canvasId: { in: candidateIds }, OR: [{ userId }] };
    if (groupIds.length) participantWhere.OR.push({ userGroupId: { in: groupIds } });
    const participants = await prisma.canvasParticipant.findMany({
      where: participantWhere,
      select: { canvasId: true, role: true, userGroupId: true, userId: true },
    });

    // Channel-related participants (for shared channel roles)
    const canvasChannelParticipants = await prisma.canvasParticipant.findMany({
      where: { canvasId: { in: candidateIds }, channelId: { not: null } },
      select: { canvasId: true, channelId: true, role: true },
    });

    const channelIds = Array.from(
      new Set(
        canvases
          .filter((c) => c.channelId && candidateIds.includes(c.id))
          .map((c) => c.channelId!)
      )
    );
    const projectIds = Array.from(
      new Set(
        canvases
          .filter((c) => c.projectId && candidateIds.includes(c.id))
          .map((c) => c.projectId!)
      )
    );

    const channelMemberships = channelIds.length
      ? await prisma.channelParticipant.findMany({
          where: { channelId: { in: channelIds }, userId },
          select: { channelId: true },
        })
      : [];
    const channelMembershipSet = new Set(channelMemberships.map((c) => c.channelId));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const guestAccessWhereOr: any[] = [];
    if (channelIds.length)
      guestAccessWhereOr.push({
        accessibleEntityType: 'CHANNEL',
        accessibleEntityId: { in: channelIds },
      });
    if (projectIds.length)
      guestAccessWhereOr.push({
        accessibleEntityType: 'PROJECT',
        accessibleEntityId: { in: projectIds },
      });

    const guestAccessRows = guestAccessWhereOr.length
      ? await prisma.guestAccess.findMany({
          where: { workspaceId, userId, OR: guestAccessWhereOr },
          select: { accessibleEntityType: true, accessibleEntityId: true },
        })
      : [];

    const guestChannelSet = new Set(
      guestAccessRows
        .filter((g) => g.accessibleEntityType === 'CHANNEL')
        .map((g) => g.accessibleEntityId)
    );
    const guestProjectSet = new Set(
      guestAccessRows
        .filter((g) => g.accessibleEntityType === 'PROJECT')
        .map((g) => g.accessibleEntityId)
    );

    const roleRank = (role: CanvasRole | undefined): number =>
      role === CanvasRole.OWNER
        ? 3
        : role === CanvasRole.EDITOR
          ? 2
          : role === CanvasRole.VIEWER
            ? 1
            : 0;
    const strongerRole = (a: { role: CanvasRole } | null, b: { role: CanvasRole } | null) => {
      if (!a) return b;
      if (!b) return a;
      return roleRank(a.role) >= roleRank(b.role) ? a : b;
    };

    const allowedCanonicalIds: string[] = [];
    for (const canonicalId of candidateIds) {
      const canvasRow = canvases.find((c) => c.id === canonicalId)!;
      const isCreator = canvasRow.createdBy === userId;

      const participant = participants.find((p) => p.canvasId === canonicalId && p.userId === userId);

      const groupParticipantEntries = participants.filter((p) => p.canvasId === canonicalId && p.userGroupId);
      let strongestGroup: { role: CanvasRole } | null = null;
      for (const gp of groupParticipantEntries) {
        strongestGroup = strongerRole(strongestGroup, { role: gp.role as CanvasRole });
      }

      // Channel-shared role
      const channelParticipants = canvasChannelParticipants.filter((p) => p.canvasId === canonicalId && p.channelId);
      let strongestChannelRole: { role: CanvasRole } | null = null;
      for (const cp of channelParticipants) {
        const chanId = cp.channelId!;
        const hasEffectiveChannelAccess =
          channelMembershipSet.has(chanId) || (workspaceRole === 'GUEST' && guestChannelSet.has(chanId));
        if (hasEffectiveChannelAccess) {
          strongestChannelRole = strongerRole(strongestChannelRole, {
            role: cp.role as CanvasRole,
          });
        }
      }

      const entityRole = strongerRole(strongestGroup, strongestChannelRole);
      const effectiveRole = participant?.role ?? entityRole?.role;
      const hasOwnerRole = effectiveRole === CanvasRole.OWNER;
      const hasEditorRole = effectiveRole === CanvasRole.EDITOR;
      const hasViewerRole = effectiveRole === CanvasRole.VIEWER;

      const hasPublicVisibilityAccess = (() => {
        if (canvasRow.visibility !== 'PUBLIC') return false;
        if (workspaceRole === 'GUEST') {
          if (canvasRow.channelId) return guestChannelSet.has(canvasRow.channelId);
          if (canvasRow.projectId) return guestProjectSet.has(canvasRow.projectId);
          return false;
        }
        return true;
      })();

      const hasGuestContainerAccess = (() => {
        if (workspaceRole !== 'GUEST') return false;
        if (canvasRow.channelId && guestChannelSet.has(canvasRow.channelId)) return true;
        if (!canvasRow.projectId) return false;
        return guestProjectSet.has(canvasRow.projectId);
      })();

      const canEdit = isCreator || hasOwnerRole || hasEditorRole;
      const canView = canEdit || hasViewerRole || hasPublicVisibilityAccess || hasGuestContainerAccess;

      if (canView) {
        allowedCanonicalIds.push(canonicalId);
      }
    }

    if (allowedCanonicalIds.length === 0) {
      return { labels: Object.fromEntries(labelsByCanvasId) };
    }

    const rows = await tagRepository.findActiveTagsBySourceIds(
      allowedCanonicalIds,
      workspaceId,
      CANVAS_LABEL_SOURCE_TYPE,
      CANVAS_LABEL_CATEGORY
    );

    for (const row of rows) {
      const label = toCanvasLabelResponse(row);
      const requestedIds = canonicalToRequested.get(row.sourceId) ?? [row.sourceId];
      for (const requestedCanvasId of requestedIds) {
        labelsByCanvasId.set(requestedCanvasId, [...(labelsByCanvasId.get(requestedCanvasId) ?? []), label]);
      }
    }

    return { labels: Object.fromEntries(labelsByCanvasId) };
  } catch (error) {
    throw canvasFailure(error, '[CANVAS-LABELS] Failed to fetch labels:', { error: 'Failed to fetch canvas labels' });
  }
}

export const canvasLabels = controller(api.canvas.labels, async ({ query, user }) => labelsOfCanvases(user, query));

/** POST /canvas/:canvasId/labels: the body is checked after the access check, as it always was. */
export async function addCanvasLabelsFor(user: AuthenticatedUser | undefined, params: { canvasId: string }, body: unknown): Promise<RouteResponse<typeof api.canvas.addLabels>> {
  try {
    const { canvasId } = params;
    if (!canvasId) {
      throw new ContractError(400, { error: 'Canvas ID is required' });
    }

    const canonicalCanvasId = await assertCanvasAccess(user, canvasId, true);

    const userId = user!.id!;
    const workspaceId = user!.workspaceId!;

    const parsedBody = CanvasLabelBodySchema.safeParse(body);
    if (!parsedBody.success) {
      throw new ContractError(400, { error: 'At least one label name is required' });
    }

    const seenKeys = new Set<string>();
    const requestedLabels: { name: string; key: string }[] = [];
    for (const rawName of parsedBody.data.names) {
      const name = normalizeCanvasLabelName(rawName);
      const key = normalizeCanvasLabelKey(name);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      requestedLabels.push({ name, key });
    }
    if (requestedLabels.length === 0) {
      throw new ContractError(400, { error: 'Label name cannot be empty' });
    }

    const existingRows = await tagRepository.findActiveTags(canonicalCanvasId, CANVAS_LABEL_SOURCE_TYPE, CANVAS_LABEL_CATEGORY);
    const existingByKey = new Map(existingRows.map((row) => [normalizeCanvasLabelKey(row.tag), row]));

    const labels: ReturnType<typeof toCanvasLabelResponse>[] = [];
    for (const { name, key } of requestedLabels) {
      const existing = existingByKey.get(key);
      if (existing) {
        labels.push(toCanvasLabelResponse(existing));
        continue;
      }

      try {
        const label = await tagRepository.insertTagRow({
          sourceId: canonicalCanvasId,
          sourceType: CANVAS_LABEL_SOURCE_TYPE,
          workspaceId,
          configKey: null,
          tagCategory: CANVAS_LABEL_CATEGORY,
          tag: name,
          method: TagMethod.MANUAL,
          reason: null,
          createdBy: userId,
          updatedBy: userId,
        });
        existingByKey.set(key, label);
        labels.push(toCanvasLabelResponse(label));
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          const fallback = await tagRepository.findActiveTag(canonicalCanvasId, CANVAS_LABEL_SOURCE_TYPE, CANVAS_LABEL_CATEGORY, name);
          if (fallback) {
            labels.push(toCanvasLabelResponse(fallback));
            continue;
          }
        }
        throw error;
      }
    }

    return { labels };
  } catch (error) {
    throw canvasFailure(error, '[CANVAS-LABELS] Failed to add label:', { error: 'Failed to add canvas label' });
  }
}

export const addCanvasLabels = controller(api.canvas.addLabels, async ({ params, body, user }) => addCanvasLabelsFor(user, params, body));

/** DELETE /canvas/:canvasId/labels: the body is checked after the access check, as it always was. */
export async function removeCanvasLabelsFor(user: AuthenticatedUser | undefined, params: { canvasId: string }, body: unknown): Promise<RouteResponse<typeof api.canvas.removeLabels>> {
  try {
    const { canvasId } = params;
    if (!canvasId) {
      throw new ContractError(400, { error: 'Canvas ID is required' });
    }

    const canonicalCanvasId = await assertCanvasAccess(user, canvasId, true);

    const parsedBody = CanvasLabelIdsBodySchema.safeParse(body);
    if (!parsedBody.success) {
      throw new ContractError(400, { error: 'At least one label ID is required' });
    }

    const userId = user!.id!;
    const workspaceId = user!.workspaceId!;
    const labelIds = Array.from(new Set(parsedBody.data.labelIds));

    const existingRows = await tagRepository.findByIds(labelIds, workspaceId);
    const removableIds = existingRows
      .filter(
        (row) =>
          row.sourceId === canonicalCanvasId &&
          row.sourceType === CANVAS_LABEL_SOURCE_TYPE &&
          row.tagCategory === CANVAS_LABEL_CATEGORY
      )
      .map((row) => row.id);

    await Promise.all(removableIds.map((id) => tagRepository.softDeleteTagRow(id, userId)));

    return { success: true as const };
  } catch (error) {
    throw canvasFailure(error, '[CANVAS-LABELS] Failed to remove label:', { error: 'Failed to remove canvas label' });
  }
}

export const removeCanvasLabels = controller(api.canvas.removeLabels, async ({ params, body, user }) => removeCanvasLabelsFor(user, params, body));

// ─── Canvas mentions ────────────────────────────────────────────────────────

const CanvasMentionSchema = z.object({
  mentionType: z.enum(['user', 'group']),
  mentionId: z.string().min(1),
  blockId: z.string().min(1),
  commentThreadId: z.string().optional(),
  mentionContext: z.enum(['canvas', 'comment']).optional(),
  slackUrl: z.string().url().optional().or(z.literal('')),
});

/**
 * POST /canvas/:canvasId/mentions
 * Event-based: notify users when a user/group is selected from the @ mention menu.
 * Body: { mentionType: 'user' | 'group', mentionId: string, blockId: string }
 * The canvas title is an UnreadableString, so it is not taken: the notifications say "a canvas".
 *
 * One API call per mention selection. No counting/deduplication - react to events.
 */
export async function notifyCanvasMention(user: AuthenticatedUser | undefined, params: { canvasId: string }, body: unknown): Promise<RouteResponse<typeof api.canvas.mentions>> {
  try {
    const { canvasId } = params;
    const validatedBody = CanvasMentionSchema.safeParse(body);

    if (!validatedBody.success) {
      throw new ContractError(400, {
        error: 'Bad request',
        message: 'Invalid request body',
        details: validatedBody.error.flatten(),
      });
    }

    const { mentionType, mentionId, blockId, commentThreadId, mentionContext, slackUrl } = validatedBody.data;
    const userId = user?.id;

    if (!userId) {
      throw new ContractError(403, { error: 'Unauthorized - user not authenticated' });
    }

    if (!canvasId) {
      throw new ContractError(400, { error: 'Canvas ID is required' });
    }

    try {
      await canvasAuthService.requireEditAccess(canvasId, userId);
    } catch {
      throw new ContractError(403, { error: 'Permission denied' });
    }

    const db = DatabaseClient.getInstance();

    // Fetch canvas to get channelId
    const canvasRecord = await db.canvas.findUnique({
      where: { id: canvasId },
      select: { channelId: true },
    });
    const canvasChannelId = canvasRecord?.channelId;

    // Fetch channel name if canvas is linked to a channel
    const channel = canvasChannelId
      ? await db.channel.findUnique({
          where: { id: canvasChannelId },
          select: { name: true },
        })
      : null;
    const channelName = channel?.name;

    // Resolve mentioned users
    const mentionedUsers: { userId: string; mentionSource: 'direct' | 'group' }[] = [];

    if (mentionType === 'user' && mentionId !== userId) {
      mentionedUsers.push({ userId: mentionId, mentionSource: 'direct' });
    } else if (mentionType === 'group') {
      const members = await getGroupMembersForNotification(mentionId).catch(() => []);
      for (const m of members) {
        if (m.userId !== userId) {
          mentionedUsers.push({ userId: m.userId, mentionSource: 'group' });
        }
      }
    }

    if (mentionedUsers.length === 0) {
      return { success: true as const, notified: 0 };
    }

    // Batch check canvas access for all mentioned users in a single query
    const uniqueUserIds = [...new Set(mentionedUsers.map((u) => u.userId))];

    // Fetch canvas details, canvas participants, sender name, and mentioned users' emails in one batch
    const [canvas, canvasParticipants, sender, mentionedUserRecords] = await Promise.all([
      db.canvas.findUnique({
        where: { id: canvasId },
        select: { createdBy: true },
      }),
      db.canvasParticipant.findMany({
        where: {
          canvasId,
          userId: { in: uniqueUserIds },
        },
        select: { userId: true },
      }),
      db.user.findUnique({ where: { id: userId }, select: { name: true } }),
      db.user.findMany({
        where: { id: { in: uniqueUserIds } },
        select: { id: true, email: true },
      }),
    ]);

    // Direct comment mentions use the same access rules as opening the canvas.
    const isDirectCommentMention = mentionContext === 'comment' && mentionType === 'user';
    if (isDirectCommentMention) {
      const access = await checkMentionedUserCanvasAccess(canvasId, mentionId);
      if (!access.canView) {
        return { success: true as const, notified: 0, skippedReason: 'no_canvas_access' as const };
      }
    }

    const canvasParticipantIds = new Set(canvasParticipants.map((p) => p.userId));
    const usersWithAccessIds = uniqueUserIds.filter(
      (uid) => isDirectCommentMention || uid === canvas?.createdBy || canvasParticipantIds.has(uid),
    );

    if (usersWithAccessIds.length === 0) {
      return { success: true as const, notified: 0 };
    }

    // Filter to users with access and create activities
    const mentionedUsersWithAccess = mentionedUsers.filter((u) => usersWithAccessIds.includes(u.userId));
    const activities = mentionedUsersWithAccess.map((u) => ({
      id: uuidv4(),
      userId: u.userId,
      actorId: userId,
      actorAction: u.mentionSource === 'direct' ? 'mentioned_user' : 'group_mention',
      actionSource: mentionContext === 'comment' ? 'canvas_comment' : 'canvas',
      actionSourceId: mentionContext === 'comment' && commentThreadId ? commentThreadId : canvasId,
      channelId: canvasChannelId ?? undefined,
      canvasId: canvasId,
      blockId: blockId ?? undefined,
      classification: ActivityClassification.PENDING,
    }));

    const senderName = sender?.name ?? 'Someone';
    // Filter to only users with access for email notifications
    const usersWithAccessSet = new Set(usersWithAccessIds);
    const userEmailMap = new Map(
      mentionedUserRecords.filter((u) => u.email && usersWithAccessSet.has(u.id)).map((u) => [u.id, u.email!])
    );
    const mentionedEmails = Array.from(userEmailMap.values());

    // Step 1: Create activities
    await activityService.createActivities(activities);

    // Step 2: Send app notifications first and collect delivered user IDs.
    // On failure, fall back to sending Slack to everyone (fail-open).
    let slackRecipientEmails = mentionedEmails;
    try {
      const { deliveredUserIds } = await notificationService.createCanvasMentionNotifications(
        usersWithAccessIds,
        canvasId,
        userId,
        senderName,
        user?.workspaceId ?? '',
        channelName,
        blockId,
        commentThreadId,
        canvasChannelId ?? undefined,
        mentionContext
      );

      slackRecipientEmails = getSlackRecipientEmails(mentionedEmails, deliveredUserIds, userEmailMap);
    } catch (error) {
      logger.error('[CANVAS-MENTIONS] Spaces notification failed — sending Slack to all recipients', { error });
    }

    // Step 3: Send Slack notifications only to users who didn't receive app notification
    await slackService.sendCanvasMentionNotifications(slackRecipientEmails, senderName, slackUrl!);

    return {
      success: true as const,
      notified: usersWithAccessIds.length,
    };
  } catch (error) {
    throw canvasFailure(error, '[CANVAS-MENTIONS] Error sending mention notifications:', {
      error: 'Failed to send mention notifications',
      message: 'An unexpected error occurred.',
    });
  }
}

export const canvasMentions = controller(api.canvas.mentions, async ({ params, body, user }) => notifyCanvasMention(user, params, body));

// ─── Canvas create ──────────────────────────────────────────────────────────

function sanitizeForLog(value: unknown): string {
  return String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}

/** A created canvas, as POST /canvas/create answers it (201). */
export type CreatedCanvas = {
  id: string;
  title: UnreadableString;
  url: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  channelId: string | null;
  viewAccessId: string;
};

/**
 * A new canvas from `title` and `markdown`, owned by `user`; refusals and failures are
 * ContractErrors (403 no user, 400 missing title or a non-string markdown, 500). The typed session route's
 * and the Claw Express copy's (`POST /api/canvas/claw/create`, CanvasController.createCanvas)
 * shared step, and the SDK's through that copy.
 */
export async function createCanvasFromMarkdown(user: AuthenticatedUser | undefined, body: unknown): Promise<CreatedCanvas> {
  try {
    const userId = user?.id;
    if (!userId) {
      throw new ContractError(403, { error: 'Unauthorized' });
    }

    // Unchecked fields, as the route has always read them. claw-auth sends no markdown: it writes the content itself, after this call.
    const { title, markdown, visibility, channelId, sdlcFolderId } = body as {
      title: UnreadableString;
      markdown?: unknown;
      visibility?: unknown;
      channelId?: string;
      sdlcFolderId?: unknown;
    };
    if (!title || (markdown !== undefined && typeof markdown !== 'string')) {
      throw new ContractError(400, { error: 'Title is required and markdown must be a string' });
    }
    const prisma = DatabaseClient.getInstance();
    const now = new Date();

    // USE THE AUTHENTICATED USER, NOT A BOT
    const creatorId = userId;

    const canvasId = uuidv4();
    const participantId = uuidv4();
    const connectId = newConnectId();

    const blocks = markdown ? await convertMarkdownToBlockNote(markdown) : [];

    await prisma.$transaction([
      prisma.canvas.create({
        data: {
          id: canvasId,
          title,
          content: [],
          workspaceId: user!.workspaceId!,
          createdBy: creatorId, // <-- AUTHENTICATED USER
          channelId: channelId || null, // <-- ASSOCIATE WITH CHANNEL IF PROVIDED
          visibility: visibility === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE',
          isTemplate: false,
          isCollaborative: true,
          lastEditedBy: creatorId,
          lastEditedAt: now,
          createdAt: now,
          updatedAt: now,
          connectId,
          ...(channelId
            ? {
                participants: {
                  create: {
                    id: uuidv4(),
                    workspaceId: user!.workspaceId!,
                    channelId,
                    role: CanvasRole.VIEWER,
                    joinedAt: now,
                    updatedAt: now,
                    canvasConnectId: connectId,
                  },
                },
              }
            : {}),
        },
      }),
      prisma.connectGroup.create({
        data: {
          entityType: ConnectEntityType.CANVAS,
          entityId: canvasId,
          hostWorkspaceId: user!.workspaceId!,
          invitedEntityId: null,
          invitedWorkspaceId: null,
          connectId,
          status: 'ACTIVE',
          createdAt: now,
          updatedAt: now,
        },
      }),
      prisma.canvasParticipant.create({
        data: {
          id: participantId,
          canvasId,
          workspaceId: user!.workspaceId!,
          userId: creatorId, // <-- AUTHENTICATED USER IS OWNER
          role: CanvasRole.OWNER,
          joinedAt: now,
          updatedAt: now,
          canvasConnectId: connectId,
        },
      }),
    ]);

    // File it where the user is working. Written here, in the same request,
    // for the reason the attachment path documents: a Zero mutator would have
    // to read the row this request just created, and the replica has not
    // caught up yet.
    if (channelId && typeof sdlcFolderId === 'string' && sdlcFolderId) {
      const parentTrack = await prisma.sdlcEntityLink.findFirst({
        where: {
          channelId,
          sourceType: 'TRACK',
          targetType: 'FOLDER',
          targetId: sdlcFolderId,
          relationType: SDLC_TRACK_FLAT_RELATION,
        },
        select: { sourceId: true },
      });
      if (parentTrack) {
        await fileTrackItemsTx(
          prisma,
          {
            channelId,
            trackId: parentTrack.sourceId,
            parent: { type: 'FOLDER', id: sdlcFolderId },
            items: [{ type: 'CANVAS', id: canvasId }],
          },
          { workspaceId: user!.workspaceId!, userId: creatorId },
        );
      } else {
        const safeSdlcFolderId = sanitizeForLog(sdlcFolderId);
        const safeChannelId = sanitizeForLog(channelId);
        const safeCanvasId = sanitizeForLog(canvasId);
        logger.warn(
          `[CanvasController] SDLC folder ${safeSdlcFolderId} is not in a track of ${safeChannelId}; canvas ${safeCanvasId} left unplaced`,
        );
      }
    }

    await keyNewCanvas(canvasId);
    // also the key, while the doc is empty, so claw-auth never writes a keyless new canvas.
    if (!(await writeCanvasContent(canvasId, blocks))) {
      throw new ContractError(500, { error: 'Failed to initialize canvas content' });
    }

    const canvasUrl = getCanvasUrl(canvasId, user?.workspaceId);

    return {
      id: canvasId,
      title,
      url: canvasUrl,
      visibility: visibility === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE',
      channelId: channelId || null,
      // the canonical id opens the canvas wherever an access id does.
      viewAccessId: canvasId,
    };
  } catch (error) {
    throw canvasFailure(error, '[CANVAS-CREATE] Error:', { error: 'Failed to create canvas' });
  }
}

/** POST /canvas/create: answers 201. */
export const createCanvas = controller(api.canvas.create, async ({ body, derived, user }, reply) => {
  if (!derived?.fields.title || derived.fields.title.textIsEmpty) {
    throw new ContractError(400, { error: 'Title is required and markdown must be a string' });
  }
  const created = await createCanvasFromMarkdown(user, body);
  reply.status(201);
  return created;
});

// ─── Canvas file upload ─────────────────────────────────────────────────────

export type UploadedCanvasFile = {
  attachmentId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  thumbnailUrl: string | null;
};

/**
 * A file the upload step stored, recorded as an attachment of canvas `canvasId` (the caller needs
 * edit access). Shared by the typed POST /canvas/upload and the SDK's canvas upload (Express);
 * each refusal is a ContractError, and a refused or failed upload removes the stored file.
 */
export async function uploadCanvasFile(
  user: AuthenticatedUser | undefined,
  body: { canvasId?: unknown; width?: unknown; height?: unknown },
  file: Express.Multer.File | undefined,
  messageAttachmentRepository: MessageAttachmentRepository = new MessageAttachmentRepository(),
): Promise<UploadedCanvasFile> {
  try {
    const { canvasId, width, height } = body as { canvasId?: string; width?: string; height?: string };
    const userId = user?.id;

    if (!userId) {
      await cleanupProxiedFile(file, { logPrefix: 'CANVAS-UPLOAD' });
      throw new ContractError(403, { error: 'Unauthorized - user not authenticated' });
    }

    if (!canvasId) {
      await cleanupProxiedFile(file, { logPrefix: 'CANVAS-UPLOAD' });
      throw new ContractError(400, { error: 'Canvas ID is required' });
    }

    // Check if user has edit permission on this canvas
    try {
      await canvasAuthService.requireEditAccess(canvasId, userId);
    } catch (error) {
      logger.warn(`[CANVAS-UPLOAD] Permission denied for user ${userId} on canvas ${canvasId}`, {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      await cleanupProxiedFile(file, { logPrefix: 'CANVAS-UPLOAD' });
      throw new ContractError(403, { error: 'Permission denied' });
    }

    if (!file) {
      throw new ContractError(400, { error: 'No file provided' });
    }

    // Parse dimensions from request body (sent by frontend for images/videos)
    const parsedWidth = width ? parseInt(width, 10) : undefined;
    const parsedHeight = height ? parseInt(height, 10) : undefined;

    logger.info(`[CANVAS-UPLOAD] Uploading file for canvas ${canvasId}:`, {
      fileSize: file.size,
      mimeType: file.mimetype,
      userId,
      width: parsedWidth,
      height: parsedHeight,
    });

    const uploadResults = await uploadFiles([file]);

    if (!uploadResults || uploadResults.length === 0) {
      logger.error(
        '[CANVAS-UPLOAD] The file upload service did not return a valid result for file:',
        { fileSize: file.size, mimeType: file.mimetype }
      );
      await cleanupProxiedFile(file, { logPrefix: 'CANVAS-UPLOAD' });
      throw new ContractError(500, { error: 'Failed to process the uploaded file.' });
    }

    const uploadedFile = uploadResults[0];

    // Use dimensions from request body (frontend) or fallback to uploadedFile dimensions
    const finalWidth = parsedWidth || uploadedFile.width;
    const finalHeight = parsedHeight || uploadedFile.height;

    if (!user?.workspaceId) {
      throw new Error('workspaceId required: no authenticated workspace');
    }
    const attachment = await messageAttachmentRepository.create({
      entityId: canvasId,
      entityType: AttachmentEntityType.CANVAS,
      conversationId: `canvas_${canvasId}`,
      channelId: null,
      originalFilename: uploadedFile.originalName,
      size: uploadedFile.fileSize,
      mimetype: uploadedFile.mimeType,
      ...(uploadedFile.attachmentId && { id: uploadedFile.attachmentId }),
      url: uploadedFile.fileUrl,
      thumbnailUrl: uploadedFile.thumbnailUrl,
      width: finalWidth,
      height: finalHeight,
      uploadedByUserId: userId,
      createdBy: userId,
      storageProvider: config.fileStorage.provider,
      workspaceId: user.workspaceId,
      metadata: {
        ...uploadedFile.metadata,
        canvasId,
        type: 'canvas_attachment',
      },
    });

    enqueueRenditions([attachment]);

    logger.info(`[CANVAS-UPLOAD] File uploaded successfully:`, {
      attachmentId: attachment.id,
      canvasId,
    });

    return {
      attachmentId: attachment.id,
      // The stored name is sealed; echo the name this request uploaded (the row was written from it).
      fileName: file.originalname,
      fileSize: attachment.size,
      mimeType: attachment.mimetype,
      thumbnailUrl: attachment.thumbnailUrl,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    await cleanupProxiedFile(file, { logPrefix: 'CANVAS-UPLOAD' });
    logger.error('[CANVAS-UPLOAD] Error uploading file:', error);
    throw new ContractError(500, {
      error: 'Failed to upload file',
      message: 'An unexpected error occurred while uploading the file.',
    });
  }
}

/** POST /canvas/upload: one file (multipart field `file`) for a canvas. */
export const uploadCanvasAttachment = controller(api.canvas.upload, { upload: uploadSingle({ nameAfterNewRow: true }) }, async ({ body, user, files }) =>
  uploadCanvasFile(user, body, files?.[0]),
);

/** POST /canvas/:canvasId/versions: a version of a canvas the caller can edit (GCS object, then the row). */
export const saveCanvasVersionRoute = controller(api.canvas.saveVersion, async ({ params, body, user }) => {
  try {
    const canvasId = await assertCanvasAccess(user, params.canvasId, true);
    const canvas = await DatabaseClient.getInstance().canvas.findUnique({
      where: { id: canvasId },
      select: { workspaceId: true, content: true, connectId: true },
    });
    if (!canvas) throw new ContractError(404, { error: 'Canvas not found' });
    let { content, contentHash } = body;
    if (isCanvasContentKeyed(canvas)) {
      if (content === undefined) {
        if (!isEncryptedBlob(canvas.content)) throw new ContractError(409, { error: 'The canvas content is not encrypted yet' });
        // the live doc: the row is no longer kept in step with it
        const read = await readCanvasContent({ id: canvasId, ...canvas }, { strict: true });
        if (read.encrypted) content = read.blob;
      }
      if (!isEncryptedBlob(content) || !content.contentHash || content.apply) {
        throw new ContractError(400, { error: 'A keyed canvas version is a sealed blob with its contentHash' });
      }
      contentHash = content.contentHash;
    } else if (!Array.isArray(content) || !contentHash) {
      throw new ContractError(400, { error: 'Send the version content and its hash' });
    }
    const id = await saveCanvasVersion(
      DatabaseClient.getInstance(),
      {
        id: body.id,
        workspaceId: canvas.workspaceId,
        canvasId,
        name: body.name.trim(),
        content,
        contentHash: contentHash!,
        createdBy: user!.id!,
        canvasConnectId: canvas.connectId,
      },
      { updatedAt: new Date() },
    );
    return { id };
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ContractError(409, { error: 'This version was just saved' });
    throw canvasFailure(error, '[CANVAS-VERSION] Failed to save:', { error: 'Failed to save canvas version' });
  }
});

/** GET /canvas/:canvasId/versions/:versionId/content: the version's blob (or blocks), for a caller who can view the canvas. */
export const canvasVersionContent = controller(api.canvas.versionContent, async ({ params, user, transitCaller }) => {
  try {
    const canvasId = await assertCanvasAccess(user, params.canvasId);
    const content = await readCanvasVersionContent(user!.workspaceId!, canvasId, params.versionId, transitCaller);
    if (content === null) throw new ContractError(404, { error: 'Canvas version not found' });
    return { content: content as never };
  } catch (error) {
    throw canvasFailure(error, '[CANVAS-VERSION] Failed to read:', { error: 'Failed to read canvas version' });
  }
});
