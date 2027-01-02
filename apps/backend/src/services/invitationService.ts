import { acceptInvitationTx4 } from '@/bypassAcl/transactions/invitationService';
/**
 * Invitation Service
 * Handles invitation creation, sending emails, and acceptance
 */

import { Invitation } from '@prisma/client';
import {
  GuestEntity,
  WorkspaceRole,
  AuthProvider,
  ChannelRole,
  CanvasRole,
  UserStatus,
  isDeskChannelType } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { resolveCanvasConnectId } from '@/database/connectGroup';
import {
  generateOrgMemberTempPassword,
} from '@/bypassAcl/workspace/orgServices';
import { logger } from '@/utils/logger';
import { emailService } from './email/factory';
import { mtlsCertificateService } from './mtlsCertificateService';
import { grantGuestDeskAccess, reconcileUserPermissions } from './permissionMatrix';
import crypto from 'crypto';
import { EmailDomainNotAllowedError, organizationDomainService } from './organizationDomainService';
import { isEmailDomainAllowed } from './emailDomainPolicy';
import { ChannelUserStatusRepository } from '@/database/repositories/channelUserStatusRepository';
import { ensureUserInGeneralChannel } from '@/utils/workspaceGeneralChannel';
import { acceptInvitationTx } from '@/bypassAcl/transactions/invitationService';
import { acceptInvitationTx2 } from '@/bypassAcl/transactions/invitationService';
import { acceptInvitationTx3 } from '@/bypassAcl/transactions/invitationService';
import type { Db, DbUser } from '@/database/db';

type TxClient = Parameters<Parameters<Db['$transaction']>[0]>[0];

export interface CreateInvitationParams {
  email: string;
  role: WorkspaceRole;
  workspaceId: string;
  invitedBy: string;
  // When provided directly (e.g. from org+workspace creation), skips inviter-org derivation
  // and the invitee-in-org check (the caller already added the invitee as an org member)
  orgId?: string;
  entityId?: string;
  entityType?: GuestEntity;
  channelId?: string;
}

export interface InvitationWithDetails extends Invitation {
  workspace: {
    name: string;
  } | null;
  organization: {
    name: string;
  } | null;
}

export class InvitationService {
  prisma: Db;
  private channelUserStatusRepository: ChannelUserStatusRepository;

  constructor() {
    this.prisma = DatabaseClient.getInstance();
    this.channelUserStatusRepository = new ChannelUserStatusRepository();
  }


  async markInvitationAccepted(tx: TxClient, invitationId: string): Promise<void> {
    const result = await tx.invitation.updateMany({
      where: {
        invitationId,
        acceptedAt: null,
      },
      data: { acceptedAt: new Date() },
    });

    if (result.count !== 1) {
      throw new Error('Invitation has already been accepted');
    }
  }

  /**
   * Create a new invitation
   */
  async createInvitation(params: CreateInvitationParams): Promise<InvitationWithDetails> {
    const { role, workspaceId, invitedBy, orgId: explicitOrgId } = params;
    const email = params.email.toLowerCase();
    if (!isEmailDomainAllowed(email)) {
      throw new EmailDomainNotAllowedError(organizationDomainService.extractEmailDomain(email));
    }

    let orgId: string;

    if (explicitOrgId) {
      // orgId supplied directly — skip inviter-org derivation and invitee-in-org check
      // (caller is responsible for having already added the invitee as an org member)
      orgId = explicitOrgId;
    } else {
      // Derive orgId from the inviting user's active org membership
      const inviter = await this.prisma.user.findUnique({
        where: { id: invitedBy },
        select: { email: true },
      });
      const inviterOrgMember = await this.prisma.orgMember.findFirst({
        where: { email: inviter?.email ?? '', leftAt: null },
        select: { orgId: true },
      });
      const derivedOrgId = inviterOrgMember?.orgId;

      if (!derivedOrgId) {
        throw new Error('You must be a member of an organization to invite others');
      }
      orgId = derivedOrgId;
    }

    // Membership comes first: an invitation only gives a workspace to someone already added.
    await organizationDomainService.assertActiveOrgMember(email, orgId);

    // Validate role — provision flow (explicit orgId) allows OWNER; normal flow allows ADMIN/MEMBER
    const validRoles: WorkspaceRole[] = explicitOrgId
      ? [WorkspaceRole.OWNER, WorkspaceRole.ADMIN, WorkspaceRole.MEMBER]
      : [
          WorkspaceRole.ADMIN,
          WorkspaceRole.MEMBER,
          WorkspaceRole.GUEST,
        ];
    const invitationRole = role && validRoles.includes(role) ? role : WorkspaceRole.MEMBER;

    if (invitationRole === 'GUEST' && (!params.entityId || !params.entityType)) {
      throw new Error('Guest invitations must target a channel or canvas');
    }

    if (invitationRole === 'GUEST' && params.entityId && params.entityType) {
      await this.validateGuestEntity(params.entityId, params.entityType, workspaceId);
    }

    const selectedOrg = await this.prisma.organization.findUnique({
      where: { orgId },
      select: { name: true },
    });

    if (!selectedOrg) {
      throw new Error('Selected organization not found');
    }

    await organizationDomainService.assertOrgMemberLimit(orgId, email);

    const existingUser = await this.prisma.user.findFirst({
      where: {
        workspaceId,
        leftAt: null,
        email,
      },
    });

    if (existingUser) {
      if (invitationRole !== 'GUEST') {
        throw new Error(`User ${email} is already a member of this workspace`);
      }
      if (existingUser.role !== 'GUEST') {
        throw new Error(`User ${email} is already a non-guest member of this workspace`);
      }

      const existingGuestAccess = await this.prisma.guestAccess.findUnique({
        where: {
          userId_accessibleEntityId_accessibleEntityType: {
            userId: existingUser.id,
            accessibleEntityId: params.entityId!,
            accessibleEntityType: params.entityType!,
          },
        },
      });

      if (existingGuestAccess) {
        throw new Error(
          `User ${email} already has guest access to this ${params.entityType?.toLowerCase()}`,
        );
      }
    }

    // Guest invites are entity-scoped so the same guest can receive multiple channel/project/canvas invites.
    // An invitation sent before the person was removed can no longer be used, so it does not block a new one.
    const removedUser = await this.prisma.user.findFirst({
      where: { workspaceId, email, leftAt: { not: null } },
      select: { leftAt: true },
    });

    const activeInvitation = await this.prisma.invitation.findFirst({
      where: {
        email,
        workspaceId,
        ...(removedUser?.leftAt ? { invitedAt: { gt: removedUser.leftAt } } : {}),
        ...(invitationRole === 'GUEST'
          ? {
              role: WorkspaceRole.GUEST,
              entityId: params.entityId,
              entityType: params.entityType,
            }
          : {}),
        acceptedAt: null,
        expiredAt: {
          gt: new Date(),
        },
      },
    });

    if (activeInvitation) {
      throw new Error(`An invitation for ${email} already exists in this workspace`);
    }

    // Calculate expiration date (15 days from now)
    const expiredAt = new Date();
    expiredAt.setDate(expiredAt.getDate() + 15);

    // Generate a unique invitationId for the invitation URL
    const invitationLinkId = crypto.randomBytes(16).toString('hex');

    // Create the invitation with workspace details
    const invitation = await this.prisma.invitation.create({
      data: {
        email,
        role: invitationRole,
        workspaceId,
        orgId,
        invitedBy,
        invitedAt: new Date(),
        expiredAt,
        invitationId: invitationLinkId,
        entityId: params.entityId,
        entityType: params.entityType,
        channelId: params.channelId,
        inviteEmailSentAt: new Date(),
      },
      include: {
        workspace: {
          select: { name: true },
        },
        organization: {
          select: { name: true },
        },
      },
    });

    logger.info(`[InvitationService] Created invitation with id=${invitation.id}`);

    return invitation;
  }

  /**
   * Pending approvals plus approved invites whose email never went out, for the org, in the caller's
   * current workspace: plain reads, so InvitationsACL and UsersACL scope both to that workspace.
   */
  async listPendingApprovals(orgId: string) {
    const invitations = await this.prisma.invitation.findMany({
      where: {
        orgId,
        acceptedAt: null,
        AND: [
          { OR: [{ expiredAt: null }, { expiredAt: { gt: new Date() } }] },
          { OR: [{ isOrgApproved: false }, { isOrgApproved: true, inviteEmailSentAt: null }] },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        role: true,
        invitedBy: true,
        invitedAt: true,
        createdAt: true,
        isOrgApproved: true,
        inviteEmailSentAt: true,
        workspace: { select: { name: true } },
      },
    });

    const inviterIds = Array.from(new Set(invitations.map(i => i.invitedBy)));
    const inviters = inviterIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: inviterIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    return { invitations, inviterById: new Map(inviters.map(u => [u.id, u])) };
  }

  /**
   * Get invitation by ID
   */
  async getInvitationById(id: string): Promise<InvitationWithDetails | null> {
    return await this.prisma.invitation.findUnique({
      where: { id },
      include: {
        workspace: {
          select: { name: true },
        },
        organization: {
          select: { name: true },
        },
      },
    });
  }

  /**
   * Get invitation by invitationId (public token)
   */
  async getInvitationByInvitationId(invitationId: string): Promise<InvitationWithDetails | null> {
    return await this.prisma.invitation.findUnique({
      where: { invitationId },
      include: {
        workspace: {
          select: { name: true },
        },
        organization: {
          select: { name: true },
        },
      },
    });
  }

  /**
   * Delete an invitation completely (used for cleanup on failure)
   */
  async deleteInvitation(id: string): Promise<void> {
    await this.prisma.invitation.delete({
      where: { id },
    });

    logger.info(`[InvitationService] Deleted invitation ${id}`);
  }

  /**
   * Mark that the invite email was actually sent (approval flow).
   * null on an approved invite means the email failed and can be resent.
   */
  async markInviteEmailSent(id: string): Promise<void> {
    await this.prisma.invitation.update({
      where: { id },
      data: { inviteEmailSentAt: new Date() },
    });
  }

  /**
   * Ensure orgMember has a password. If not, generate a temporary one,
   * hash it, store it, and return the plaintext for the invitation email.
   */
  async generateOrgMemberPassword(email: string): Promise<string | null> {
    return generateOrgMemberTempPassword(this.prisma, email);
  }

  /**
   * Send invitation email using the configured email service
   */
  async sendInvitationEmail(params: {
    to: string;
    inviterName: string;
    workspaceName: string;
    invitationLink: string;
    invitationId: string;
    tempPassword?: string;
  }): Promise<{ success: boolean; messageId?: string; error?: string }> {
    const { to, inviterName, workspaceName, invitationLink, invitationId, tempPassword } = params;

    const result = await emailService.sendInvitationEmail({
      to,
      inviterName,
      workspaceName,
      invitationLink,
      invitationId,
      tempPassword,
    });

    if (result.success) {
      logger.info(`[InvitationService] Invitation email sent, messageId: ${result.messageId}`);
    } else {
      logger.error(`[InvitationService] Failed to send invitation email: ${result.error}`);
    }

    return result;
  }

  private async ensureChannelGuestState(channelId: string, userId: string, workspaceId: string, tx: TxClient): Promise<void> {
    await tx.channelParticipant.upsert({
      where: {
        channelId_userId: {
          channelId,
          userId,
        },
      },
      update: {},
      create: {
        channelId,
        userId,
        workspaceId,
        role: ChannelRole.MEMBER,
      },
    });

    await this.channelUserStatusRepository.upsert(channelId, userId, {
      lastViewedAt: new Date(),
    }, tx);
  }

  private async assertCanvasInWorkspace(canvasId: string, workspaceId: string, tx: TxClient): Promise<void> {
    const canvas = await tx.canvas.findUnique({
      where: { id: canvasId },
      select: {
        channelId: true,
        projectId: true,
        createdBy: true,
      },
    });

    if (!canvas) {
      throw new Error('Guest invitation target canvas does not exist');
    }

    if (canvas.channelId) {
      const channel = await tx.channel.findFirst({
        where: { id: canvas.channelId, workspaceId },
        select: { id: true },
      });
      if (!channel) {
        throw new Error('Guest invitation target canvas is not in this workspace');
      }
      return;
    }

    if (canvas.projectId) {
      const project = await tx.project.findFirst({
        where: { id: canvas.projectId, workspaceId },
        select: { id: true },
      });
      if (!project) {
        throw new Error('Guest invitation target canvas is not in this workspace');
      }
      return;
    }

    const creator = await tx.user.findFirst({
      where: { id: canvas.createdBy, workspaceId },
      select: { id: true },
    });
    if (!creator) {
      throw new Error('Guest invitation target canvas is not in this workspace');
    }
  }

  private async validateGuestEntity(
    entityId: string,
    entityType: string,
    workspaceId: string,
  ): Promise<void> {
    switch (entityType) {
      case GuestEntity.CHANNEL: {
        const channel = await this.prisma.channel.findFirst({
          where: { id: entityId, workspaceId, isArchived: false },
          select: { id: true },
        });
        if (!channel) {
          throw new Error('Guest invitation target channel does not exist in this workspace');
        }
        return;
      }

      case GuestEntity.CANVAS: {
        const canvas = await this.prisma.canvas.findUnique({
          where: { id: entityId },
          select: { channelId: true, projectId: true, createdBy: true },
        });
        if (!canvas) {
          throw new Error('Guest invitation target canvas does not exist');
        }
        if (canvas.channelId) {
          const channel = await this.prisma.channel.findFirst({
            where: { id: canvas.channelId, workspaceId },
            select: { id: true },
          });
          if (!channel) {
            throw new Error('Guest invitation target canvas is not in this workspace');
          }
        } else if (canvas.projectId) {
          const project = await this.prisma.project.findFirst({
            where: { id: canvas.projectId, workspaceId },
            select: { id: true },
          });
          if (!project) {
            throw new Error('Guest invitation target canvas is not in this workspace');
          }
        } else {
          const creator = await this.prisma.user.findFirst({
            where: { id: canvas.createdBy, workspaceId },
            select: { id: true },
          });
          if (!creator) {
            throw new Error('Guest invitation target canvas is not in this workspace');
          }
        }
        return;
      }

      default:
        throw new Error(`Unsupported guest invitation entity type: ${entityType}`);
    }
  }

  async grantGuestEntityAccess(userId: string, invitation: Invitation, tx: TxClient): Promise<string | null> {
    if (invitation.role !== 'GUEST') {
      return null;
    }

    const workspaceId = invitation.workspaceId;
    const entityId = invitation.entityId;
    const entityType = invitation.entityType;

    if (!workspaceId || !entityId || !entityType) {
      throw new Error('Guest invitation is missing its target entity');
    }

    await tx.guestAccess.upsert({
      where: {
        userId_accessibleEntityId_accessibleEntityType: {
          userId,
          accessibleEntityId: entityId,
          accessibleEntityType: entityType,
        },
      },
      update: {
        workspaceId,
        invitedBy: invitation.invitedBy,
      },
      create: {
        userId,
        accessibleEntityId: entityId,
        accessibleEntityType: entityType,
        workspaceId,
        invitedBy: invitation.invitedBy,
        createdAt: new Date(),
      },
    });

    logger.info(`[InvitationService] Granted guest access userId=${userId} entityId=${entityId} entityType=${entityType}`);

    if (entityType === GuestEntity.CHANNEL) {
      const channel = await tx.channel.findFirst({
        where: { id: entityId, workspaceId },
        select: { id: true, isArchived: true },
      });
      if (!channel) {
        throw new Error('Guest invitation target channel does not exist in this workspace');
      }
      if (channel.isArchived) {
        throw new Error('Guest invitation target channel is archived');
      }

      await this.ensureChannelGuestState(entityId, userId, workspaceId, tx);
      return `/${workspaceId}/chat/dir/${entityId}`;
    }

    if (entityType === GuestEntity.CANVAS) {
      await this.assertCanvasInWorkspace(entityId, workspaceId, tx);
      const canvasConnectId = await resolveCanvasConnectId(tx, entityId);
      await tx.canvasParticipant.upsert({
        where: {
          canvasId_userId: {
            canvasId: entityId,
            userId,
          },
        },
        update: {},
        create: {
          canvasId: entityId,
          userId,
          workspaceId,
          role: CanvasRole.VIEWER,
          ...(canvasConnectId ? { canvasConnectId } : {}),
        },
      });
      return `/${workspaceId}/chat/canvas/${entityId}`;
    }

    throw new Error(`Unsupported guest invitation entity type: ${entityType}`);
  }

  /**
   * Handle guest invitation acceptance: creates orgMember with GUEST role,
   * workspace user, GuestAccess, and entity-specific participant.
   * Returns the created user and a frontend redirect path for the invited entity.
   */
  async handleGuestAcceptance(
    invitation: Invitation,
    userData: {
      id: string;
      email: string;
      name: string;
      providerUserId: string;
      authProvider: string;
    },
    tx: TxClient,
  ): Promise<{ user: DbUser; redirectPath: string | null }> {
    const orgMember = await tx.orgMember.findUnique({
      where: { email: userData.email.toLowerCase() },
    });

    if (orgMember && orgMember.leftAt) {
      throw new Error(`Cannot accept invitation — ${userData.email} is no longer part of the organization`);
    }

    if (!orgMember) {
      throw new Error(`${userData.email} has to be added to the organization before accepting`);
    }

    const newWorkspaceUser = await tx.user.create({
      data: {
        email: userData.email,
        name: userData.name,
        providerUserId: userData.providerUserId,
        authProvider: userData.authProvider as AuthProvider,
        workspaceId: invitation.workspaceId!,
        role: invitation.role,
        status: UserStatus.ACTIVE,
        orgMemberId: orgMember.memberId,
      },
    });
    logger.info(`[DEBUG] [handleGuestAcceptance] Created new workspace GUEST user id=${newWorkspaceUser.id}`);

    const redirectPath = await this.grantGuestEntityAccess(newWorkspaceUser.id, invitation, tx);

    return { user: newWorkspaceUser, redirectPath };
  }

  /**
   * Accept an invitation and create a user
   */
  async acceptInvitation(params: {
    invitationId: string;
    userData: {
      id: string;
      email: string;
      name: string;
      providerUserId: string;
      authProvider: string;
    };
  }): Promise<{ user: DbUser; redirectPath: string | null }> {
    const { invitationId, userData } = params;

    const invitation = await this.prisma.invitation.findUnique({
      where: { invitationId: invitationId },
    });

    logger.info(`[DEBUG] [acceptInvitation] Looking up invitation → found=${!!invitation} id=${invitation?.id ?? 'none'}`);

    if (!invitation) {
      throw new Error('Invitation not found');
    }

    // Check if invitation is expired
    if (invitation.expiredAt && invitation.expiredAt < new Date()) {
      logger.warn(`[DEBUG] [acceptInvitation] Invitation ${invitation.id} expired at ${invitation.expiredAt.toISOString()}`);
      throw new Error('Invitation has expired');
    }

    // Verify the email matches
    if (invitation.email.toLowerCase() !== userData.email.toLowerCase()) {
      logger.warn(`[DEBUG] [acceptInvitation] Email mismatch for invitation ${invitation.id} (userId=${userData.id})`);
      throw new Error('Email does not match the invitation');
    }

    if (invitation.acceptedAt) {
      logger.warn(`[DEBUG] [acceptInvitation] Invitation ${invitation.id} was already accepted at ${invitation.acceptedAt.toISOString()}`);
      throw new Error('Invitation has already been accepted');
    }

    if (invitation.isOrgApproved === false) {
      throw new Error('This invitation is pending admin approval');
    }

    logger.info(`[DEBUG] [acceptInvitation] Invitation valid. workspaceId=${invitation.workspaceId} orgId=${invitation.orgId ?? 'null'} role=${invitation.role}`);

    const resolvedOrgId = invitation.orgId ?? (
      await this.prisma.workspace.findUnique({
        where: { id: invitation.workspaceId! },
        select: { orgId: true },
      })
    )?.orgId ?? null;

    logger.info(`[DEBUG] [acceptInvitation] resolvedOrgId=${resolvedOrgId ?? 'null'} (from invitation.orgId=${invitation.orgId ?? 'null'})`);

    if (resolvedOrgId) {
      await organizationDomainService.assertActiveOrgMember(userData.email, resolvedOrgId);
    }

    // Check if user already exists in this workspace (duplicate accept guard)
    const existingWorkspaceUser = await this.prisma.user.findFirst({
      where: {
        workspaceId: invitation.workspaceId!,
        OR: [
          { providerUserId: userData.providerUserId },
          { email: userData.email },
          { email: userData.email.toLowerCase() },
        ],
      },
    });
    logger.info(`[DEBUG] [acceptInvitation] User providerUserId=${userData.providerUserId} already in workspace ${invitation.workspaceId}: ${!!existingWorkspaceUser}`);

    if (existingWorkspaceUser?.leftAt && invitation.invitedAt <= existingWorkspaceUser.leftAt) {
      throw new Error('You were removed from this workspace after this invitation was sent. Ask for a new invitation.');
    }

    let newWorkspaceUser: DbUser;
    let redirectPath: string | null = null;

    if (!existingWorkspaceUser && invitation.role === 'GUEST') {
      const guestResult = await acceptInvitationTx(this, invitationId, invitation, userData);
      newWorkspaceUser = guestResult.user;
      redirectPath = guestResult.redirectPath;
    } else if (existingWorkspaceUser) {
      if (invitation.role === 'GUEST') {
        if (existingWorkspaceUser.role !== 'GUEST') {
          throw new Error('Existing workspace members cannot accept guest invitations');
        }

        const orgMember = await this.prisma.orgMember.findUnique({
          where: { email: userData.email.toLowerCase() },
          select: { leftAt: true },
        });
        if (orgMember?.leftAt) {
          throw new Error(`Cannot accept invitation — ${userData.email} is no longer part of the organization`);
        }

        const guestResult = await acceptInvitationTx2(this, invitationId, existingWorkspaceUser, invitation);
        newWorkspaceUser = guestResult.user;
        redirectPath = guestResult.redirectPath;
        logger.info(`[DEBUG] [acceptInvitation] Granted existing guest user id=${newWorkspaceUser.id} access to invitation entity`);
      } else {
        // User exists: rejoin if they had left; an active account is left as it is
        newWorkspaceUser = await acceptInvitationTx3(this, invitationId, existingWorkspaceUser, invitation);
        logger.info(`[DEBUG] [acceptInvitation] Accepted for existing user id=${newWorkspaceUser.id}`);
      }
    } else {
      // New workspace user for an existing org member
      if (resolvedOrgId) {
        await organizationDomainService.assertOrgMemberLimit(resolvedOrgId, userData.email);
      }

      newWorkspaceUser = await acceptInvitationTx4(invitationId, userData, invitation, this);
    }

    // ── Post-commit side effects (best-effort, must not roll back the
    //    transaction above). These are idempotent or error-swallowing. ──

    // An earlier deactivation blocks mTLS enrollment for this email. Not awaited: never throws, logs its own failure.
    void mtlsCertificateService.reactivateUser(userData.email);

    // Reconcile role-based resource permissions via the centralized permission matrix.
    // Not add-only: a re-accepted invitation can demote an existing user's workspace role.
    await reconcileUserPermissions(newWorkspaceUser.id, newWorkspaceUser.id);
    logger.info(`[InvitationService] Permission grants completed for ${invitation.role} user ${newWorkspaceUser.id}`);

    if (
      invitation.role === 'GUEST' &&
      invitation.entityType === GuestEntity.CHANNEL &&
      invitation.entityId &&
      invitation.workspaceId
    ) {
      const channel = await this.prisma.channel.findUnique({
        where: { id: invitation.entityId },
        select: { type: true },
      });
      if (channel && isDeskChannelType(channel.type)) {
        await grantGuestDeskAccess(newWorkspaceUser.id, userData.email, invitation.workspaceId);
      }
    }

    logger.info(`[InvitationService] User ${newWorkspaceUser.id} accepted invitation ${invitation.id} to workspace ${invitation.workspaceId}`);

    if (invitation.role !== 'GUEST' && invitation.workspaceId) {
      await ensureUserInGeneralChannel(
        this.prisma,
        invitation.workspaceId,
        newWorkspaceUser.id,
        ChannelRole.MEMBER,
      );
    }

    return { user: newWorkspaceUser, redirectPath };
  }
}

// Export singleton instance
export const invitationService = new InvitationService();
