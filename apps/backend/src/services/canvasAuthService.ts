import { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { newConnectId, ConnectEntityType } from '@/database/connectGroup';
import {
  resolveCanvasHierarchy,
  GuestEntity,
  CanvasRole,
  ChannelRole,
  ChannelType,
  WorkspaceRole,
  CanvasVisibility,
  SDLC_HUB_KNOWLEDGE_FOLDER,
  type UnreadableString,
} from '@xyne/shared';
import { logger } from '@/utils/logger';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { repositories } from '@/database/repositories';

export interface CanvasAuthResult {
  hasAccess: boolean;
  canEdit: boolean;
  canView: boolean;
  role?: CanvasRole;
  canvas?: {
    id: string;
    createdBy: string;
    visibility: string;
  };
  crossWorkspace?: boolean;
}

class CanvasAuthService {
  private roleRank(role: CanvasRole | undefined): number {
    return role === CanvasRole.OWNER
      ? 3
      : role === CanvasRole.EDITOR
        ? 2
        : role === CanvasRole.VIEWER
          ? 1
          : 0;
  }

  private strongerRole(
    a: { role: CanvasRole } | null,
    b: { role: CanvasRole } | null
  ): { role: CanvasRole } | null {
    if (!a) return b;
    if (!b) return a;
    return this.roleRank(a.role) >= this.roleRank(b.role) ? a : b;
  }

  private async getCurrentUserContext(
    userId: string,
    dbClient: typeof db = db
  ): Promise<{ role: WorkspaceRole; workspaceId: string } | null> {
    const user = await dbClient.user.findUnique({
      where: { id: userId },
      select: { role: true, workspaceId: true },
    });
    if (!user?.workspaceId) {
      return null;
    }
    return { role: user.role as WorkspaceRole, workspaceId: user.workspaceId };
  }

  private async hasGuestChannelAccess(
    userId: string,
    workspaceId: string,
    channelId: string,
    dbClient: typeof db = db
  ): Promise<boolean> {
    const channel = await dbClient.channel.findUnique({
      where: { id: channelId },
      select: { workspaceId: true },
    });
    if (!channel || channel.workspaceId !== workspaceId) {
      return false;
    }

    const directGuestAccess = await dbClient.guestAccess.findFirst({
      where: {
        workspaceId,
        userId,
        accessibleEntityType: GuestEntity.CHANNEL,
        accessibleEntityId: channelId,
      },
      select: { id: true },
    });
    return Boolean(directGuestAccess);
  }

  private async hasEffectiveChannelAccess(
    userId: string,
    context: { role: WorkspaceRole; workspaceId: string } | null,
    channelId: string,
    dbClient: typeof db = db
  ): Promise<boolean> {
    const membership = await dbClient.channelParticipant.findUnique({
      where: {
        channelId_userId: {
          channelId,
          userId,
        },
      },
      select: { channelId: true },
    });
    if (membership) {
      return true;
    }

    if (context?.role !== WorkspaceRole.GUEST) {
      return false;
    }

    return this.hasGuestChannelAccess(userId, context.workspaceId, channelId, dbClient);
  }

  private async getChannelSharedRole(
    canvasId: string,
    userId: string,
    context: { role: WorkspaceRole; workspaceId: string } | null,
    dbClient: typeof db = db
  ): Promise<{ role: CanvasRole } | null> {
    const channelParticipants = await dbClient.canvasParticipant.findMany({
      where: {
        canvasId,
        channelId: { not: null },
      },
      select: { role: true, channelId: true },
    });

    let strongestRole: { role: CanvasRole } | null = null;
    for (const participant of channelParticipants) {
      if (!participant.channelId) continue;
      if (await this.hasEffectiveChannelAccess(userId, context, participant.channelId, dbClient)) {
        strongestRole = this.strongerRole(strongestRole, { role: participant.role as CanvasRole });
      }
    }

    return strongestRole;
  }

  private async hasPublicVisibilityAccess(
    canvas: { visibility: string; channelId: string | null; projectId: string | null },
    userId: string,
    context: { role: WorkspaceRole; workspaceId: string } | null,
    dbClient: typeof db = db
  ): Promise<boolean> {
    if (canvas.visibility !== 'PUBLIC') {
      return false;
    }
    if (context?.role === WorkspaceRole.GUEST) {
      if (canvas.channelId) {
        return this.hasGuestChannelAccess(userId, context.workspaceId, canvas.channelId, dbClient);
      }
      return false;
    }
    return true;
  }

  private async hasGuestContainerAccess(
    canvas: { channelId: string | null; projectId: string | null },
    userId: string,
    context: { role: WorkspaceRole; workspaceId: string } | null,
    dbClient: typeof db = db
  ): Promise<boolean> {
    if (context?.role !== WorkspaceRole.GUEST) {
      return false;
    }
    if (
      canvas.channelId &&
      (await this.hasGuestChannelAccess(userId, context.workspaceId, canvas.channelId, dbClient))
    ) {
      return true;
    }
    return false;
  }

  async checkCanvasAccess(
    canvasId: string,
    userId: string,
    dbClient: typeof db = db
  ): Promise<CanvasAuthResult> {
    try {
      const currentUserContext = await this.getCurrentUserContext(userId, dbClient);
      if (!currentUserContext) {
        logger.warn(`[CanvasAuth] User ${userId} has no workspace; denying canvas ${canvasId}`);
        return {
          hasAccess: false,
          canEdit: false,
          canView: false,
        };
      }

      let canvas = await dbClient.canvas.findUnique({
        where: { id: canvasId },
        select: {
          id: true,
          workspaceId: true,
          createdBy: true,
          visibility: true,
          channelId: true,
          folderId: true,
          projectId: true,
          sdlcArtifact: { select: { artifactType: true } },
          metadata: true,
        },
      });

      // Backward-compat: pre-XYNE-17290 callers may pass a legacy
      // viewAccessId or editAccessId instead of the canonical id (stored in
      // old chat message URLs, y-sweet client cache, etc.). If the id lookup
      // misses, try to resolve as a legacy access id and use the canonical
      // row. Note: this does NOT reintroduce the capability-URL edit gate —
      // edit privileges still flow through participant checks below.
      if (!canvas) {
        canvas = await dbClient.canvas.findFirst({
          where: {
            workspaceId: currentUserContext.workspaceId,
            OR: [{ viewAccessId: canvasId }, { editAccessId: canvasId }],
          },
          select: {
            id: true,
            workspaceId: true,
            createdBy: true,
            visibility: true,
            channelId: true,
            folderId: true,
            projectId: true,
            sdlcArtifact: { select: { artifactType: true } },
            metadata: true,
          },
        });
      }

      if (!canvas) {
        logger.warn(`[CanvasAuth] Canvas not found: ${canvasId}`);
        return {
          hasAccess: false,
          canEdit: false,
          canView: false,
        };
      }

      if (canvas.workspaceId !== currentUserContext.workspaceId) {
        logger.warn('[CanvasAuth] Cross-workspace canvas access denied', {
          userId,
          canvasId: canvas.id,
          requestedAs: canvasId,
          userWorkspaceId: currentUserContext.workspaceId,
          canvasWorkspaceId: canvas.workspaceId,
        });
        return {
          hasAccess: false,
          canEdit: false,
          canView: false,
          crossWorkspace: true,
        };
      }

      const isCreator = canvas.createdBy === userId;
      const isHubKnowledge = canvas.folderId
        ? Boolean(
            await dbClient.canvasFolder.findFirst({
              where: {
                id: canvas.folderId,
                name: SDLC_HUB_KNOWLEDGE_FOLDER,
                channel: { type: ChannelType.SDLC },
              },
              select: { id: true },
            })
          )
        : false;
      const isHubKnowledgeChannelAdmin = Boolean(
        isHubKnowledge &&
        canvas.channelId &&
        (await dbClient.channelParticipant.findFirst({
          where: { channelId: canvas.channelId, userId, role: ChannelRole.ADMIN },
          select: { id: true },
        }))
      );

      const participant = await dbClient.canvasParticipant.findUnique({
        where: {
          canvasId_userId: {
            canvasId: canvas.id,
            userId,
          },
        },
        select: { role: true },
      });

      const groupIds = (
        await dbClient.userGroupMapping.findMany({
          where: { userId },
          select: { userGroupId: true },
        })
      ).map((mapping) => mapping.userGroupId);
      const groupParticipant = groupIds.length
        ? await dbClient.canvasParticipant.findFirst({
            where: {
              canvasId: canvas.id,
              userGroupId: { in: groupIds },
            },
            select: { role: true },
          })
        : null;

      const channelParticipant = await this.getChannelSharedRole(
        canvas.id,
        userId,
        currentUserContext,
        dbClient
      );

      const hasPublicVisibilityAccess = await this.hasPublicVisibilityAccess(
        canvas,
        userId,
        currentUserContext,
        dbClient
      );

      const entityRole = this.strongerRole(
        groupParticipant as Parameters<typeof this.strongerRole>[0],
        channelParticipant
      );
      const effectiveRole = isHubKnowledgeChannelAdmin
        ? CanvasRole.EDITOR
        : (participant?.role ?? entityRole?.role);
      const hasOwnerRole = effectiveRole === CanvasRole.OWNER;
      const hasEditorRole = effectiveRole === CanvasRole.EDITOR;
      const hasViewerRole = effectiveRole === CanvasRole.VIEWER;
      const hasGuestContainerAccess = await this.hasGuestContainerAccess(
        canvas,
        userId,
        currentUserContext,
        dbClient
      );

      const canEdit = isCreator || hasOwnerRole || hasEditorRole || isHubKnowledgeChannelAdmin;

      const canView =
        canEdit || hasViewerRole || hasPublicVisibilityAccess || hasGuestContainerAccess;

      const hasAccess = canView;

      logger.debug(`[CanvasAuth] Access check for canvas ${canvas.id}:`, {
        userId,
        isCreator,
        participantRole: effectiveRole,
        hasPublicVisibilityAccess,
        canEdit,
        canView,
      });

      return {
        hasAccess,
        canEdit,
        canView,
        role: effectiveRole as CanvasRole,
        canvas: {
          id: canvas.id,
          createdBy: canvas.createdBy,
          visibility: canvas.visibility,
        },
      };
    } catch (error) {
      logger.error('[CanvasAuth] Error checking canvas access:', error);
      throw error;
    }
  }

  getYSweetAuthorizationLevel(canEdit: boolean): 'full' | 'read-only' {
    return canEdit ? 'full' : 'read-only';
  }

  async requireEditAccess(canvasIdOrAccessId: string, userId: string): Promise<void> {
    const auth = await this.checkCanvasAccess(canvasIdOrAccessId, userId);

    if (!auth.hasAccess) {
      throw new Error('Canvas not found');
    }

    if (!auth.canEdit) {
      throw new Error('Edit permission denied');
    }
  }

  async requireViewAccess(canvasIdOrAccessId: string, userId: string): Promise<void> {
    const auth = await this.checkCanvasAccess(canvasIdOrAccessId, userId);

    if (!auth.hasAccess) {
      throw new Error('Canvas not found');
    }

    if (!auth.canView) {
      throw new Error('View permission denied');
    }
  }

  async createCanvasForUser(
    canvasId: string,
    userId: string,
    options?: {
      channelId?: string;
      projectId?: string;
      folderId?: string;
      /** Canvas.title is sealed: a composed box is stored as it is. */
      title?: string | UnreadableString;
      metadata?: Record<string, unknown>;
      /**
       * Share the new canvas with its home channel as VIEWER, so everyone in
       * the channel can open it while General access stays Restricted. Set only
       * by the channel Canvas tab / Canvases page; other creators (call notes,
       * composer, recordings) leave it off.
       */
      grantChannelViewer?: boolean;
    }
  ): Promise<void> {
    try {
      const {
        folderId,
        projectId: resolvedProjectId,
        channelId: resolvedChannelId,
      } = await resolveCanvasHierarchy({
        folderId: options?.folderId,
        projectId: options?.projectId,
        channelId: options?.channelId,
        loadFolder: (folderId) =>
          db.canvasFolder.findUnique({
            where: { id: folderId },
            select: { projectId: true, channelId: true },
          }),
        loadChannel: (channelId) =>
          db.channel.findUnique({
            where: { id: channelId },
            // resolveCanvasHierarchy only needs to confirm the channel exists now
            // (the project-mismatch check was removed); no channel.projectId read.
            select: { id: true },
          }),
      });

      if (resolvedChannelId != null) {
        const channel = await db.channel.findUnique({
          where: { id: resolvedChannelId },
          select: { isArchived: true },
        });

        if (!channel) {
          throw new Error('Channel not found');
        }

        if (channel.isArchived) {
          throw new Error('Channel is archived');
        }

        const channelMembership = await db.channelParticipant.findUnique({
          where: {
            channelId_userId: {
              channelId: resolvedChannelId,
              userId,
            },
          },
        });

        if (!channelMembership) {
          throw new Error('User does not have permission to create canvas in this channel');
        }
      }
      const creator = await db.user.findUnique({
        where: { id: userId },
        select: { workspaceId: true },
      });
      if (!creator?.workspaceId) {
        throw new Error(`Could not find workspaceId for user ${userId}`);
      }
      const workspaceId = creator.workspaceId;

      const connectId = newConnectId();
      const connectNow = new Date();
      await db.$transaction([
        db.canvas.create({
          data: {
            id: canvasId,
            createdBy: userId,
            workspaceId,
            visibility: CanvasVisibility.PRIVATE,
            title: options?.title || 'Untitled Canvas',
            content: [],
            isCollaborative: true,
            connectId,
            ...(resolvedChannelId ? { channelId: resolvedChannelId } : {}),
            ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
            ...(folderId ? { folderId } : {}),
            ...(options?.metadata ? { metadata: options.metadata as Prisma.InputJsonValue } : {}),
          },
        }),
        db.connectGroup.create({
          data: {
            entityType: ConnectEntityType.CANVAS,
            entityId: canvasId,
            hostWorkspaceId: workspaceId,
            invitedEntityId: null,
            invitedWorkspaceId: null,
            connectId,
            status: 'ACTIVE',
            createdAt: connectNow,
            updatedAt: connectNow,
          },
        }),
        db.canvasParticipant.upsert({
          where: { canvasId_userId: { canvasId, userId } },
          create: {
            canvasId,
            userId,
            workspaceId,
            role: CanvasRole.OWNER,
            canvasConnectId: connectId,
          },
          update: {
            workspaceId,
            role: CanvasRole.OWNER,
          },
        }),
      ]);

      logger.info(`Auto-created canvas ${canvasId} for user ${userId}`);

      // Share with the home channel as VIEWER: the same row the share dialog's
      // addChannelParticipant writes, so it shows in "Who has access" and can be
      // changed or removed there. Written after the transaction because the
      // CanvasParticipant write ACL only admits it once the canvas and its
      // creator's OWNER row exist. A failure leaves the canvas private to its
      // creator (the old behaviour) rather than failing the create.
      if (options?.grantChannelViewer && resolvedChannelId) {
        try {
          await db.canvasParticipant.create({
            data: {
              canvasId,
              channelId: resolvedChannelId,
              workspaceId,
              role: CanvasRole.VIEWER,
              canvasConnectId: connectId,
            },
          });
        } catch (shareError) {
          logger.error('[CanvasAuthService] Failed to share new canvas with its channel', {
            canvasId,
            channelId: resolvedChannelId,
            error: shareError,
          });
        }
      }

      // Queue Vespa indexing for the canvas
      try {
        const userWorkspace = await db.user.findUnique({
          where: { id: userId },
          select: { workspaceId: true },
        });
        await vespaQueue.addJob({
          schema: fileSchema,
          docId: canvasId,
          jobType: 'feed',
          userId,
          app: SubApp.CANVAS,
          ...(userWorkspace?.workspaceId ? { workspaceId: userWorkspace.workspaceId } : {}),
        });
        logger.info(`[CanvasAuthService] Queued Vespa indexing for canvas ${canvasId}`);
      } catch (vespaError) {
        logger.error(
          `[CanvasAuthService] Failed to queue Vespa job for canvas ${canvasId}:`,
          vespaError
        );
      }
    } catch (error) {
      logger.error('Failed to auto-create canvas', { canvasId, userId, error });
      throw error;
    }
  }

  async syncNotesCanvasTitle(callDbId: string, callTitle: string): Promise<void> {
    const call = await repositories.calls.findById(callDbId);
    const notesCanvasId = (call?.metadata as Record<string, unknown> | null)?.notesCanvasId;
    if (typeof notesCanvasId !== 'string' || !notesCanvasId) {
      return;
    }

    await db.canvas.update({
      where: { id: notesCanvasId },
      data: { title: `Notes: ${callTitle}` },
    });
  }

  /**
   * Mirrors syncNotesCanvasTitle for the Detailed Summary canvas. Needed
   * because summary generation reads Call.title concurrently with AI title
   * generation (a race), so the summary canvas frequently gets created with
   * a timestamp-fallback title before the real one is known — this corrects
   * it once the title is actually saved.
   */
  async syncDetailedSummaryCanvasTitle(callDbId: string, callTitle: string): Promise<void> {
    const call = await repositories.calls.findById(callDbId);
    const detailedSummaryCanvasId = (call?.metadata as Record<string, unknown> | null)
      ?.detailedSummaryCanvasId;
    if (typeof detailedSummaryCanvasId !== 'string' || !detailedSummaryCanvasId) {
      return;
    }

    await db.canvas.update({
      where: { id: detailedSummaryCanvasId },
      data: { title: `Summary: ${callTitle}` },
    });
  }
}

export const canvasAuthService = new CanvasAuthService();
