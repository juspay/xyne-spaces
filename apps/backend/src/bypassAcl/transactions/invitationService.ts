import { AuthProvider, UserStatus } from '@xyne/shared';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { logger } from '@/utils/logger';
import { InvitationService } from '@/services/invitationService';
import { OrgMembershipError } from '@/services/organizationDomainService';
import { transaction, inWorkspace } from '../base';
export function acceptInvitationTx(self: InvitationService, invitationId: string, invitation: any, userData: { id: string; email: string; name: string; providerUserId: string; authProvider: string; }) {
  return transaction(['Canvas', 'CanvasParticipant', 'Channel', 'ChannelParticipant', 'ChannelUserStatus', 'GuestAccess', 'Invitation', 'OrgMember', 'Project', 'User'], 'acceptInvitation: invitation accept plus guest org-member, user and entity-access rows must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    await self.markInvitationAccepted(tx, invitationId);
    const result = await self.handleGuestAcceptance(invitation, userData, tx);
    return result;
  });
}
export function acceptInvitationTx2(self: InvitationService, invitationId: string, existingWorkspaceUser: any, invitation: any) {
  return transaction(['Canvas', 'CanvasParticipant', 'Channel', 'ChannelParticipant', 'ChannelUserStatus', 'GuestAccess', 'Invitation', 'Project', 'User'], 'acceptInvitation: invitation accept plus user reactivate and guest entity-access rows must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    await self.markInvitationAccepted(tx, invitationId);
    const reactivatedUser = await tx.user.update({
      where: { id: existingWorkspaceUser.id },
      data: {
        leftAt: null,
        status: UserStatus.ACTIVE,
      },
    });
    const path = await self.grantGuestEntityAccess(reactivatedUser.id, invitation, tx);
    return { user: reactivatedUser, redirectPath: path };
  });
}
export function acceptInvitationTx3(self: InvitationService, invitationId: string, existingWorkspaceUser: any, invitation: any) {
  return transaction(['Invitation', 'User'], 'acceptInvitation: invitation accept plus user rejoin must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    await self.markInvitationAccepted(tx, invitationId);
    // An active account keeps its role: an old invitation must not change it.
    if (!existingWorkspaceUser.leftAt) {
      return existingWorkspaceUser;
    }
    return tx.user.update({
      where: { id: existingWorkspaceUser.id },
      data: {
        leftAt: null,
        role: invitation.role,
        status: UserStatus.ACTIVE,
      },
    });
  });
}

export function acceptInvitationTx4(invitationId: string, userData: { id: string; email: string; name: string; providerUserId: string; authProvider: string; }, invitation: any, self: InvitationService) {
  return transaction(['Invitation', 'OrgMember', 'User'], 'acceptInvitation: invitation accept plus new-user row must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    await self.markInvitationAccepted(tx, invitationId);
    const orgMember = await tx.orgMember.findUnique({
      where: { email: userData.email.toLowerCase() },
      select: { memberId: true },
    });
    if (!orgMember) {
      throw new Error(`${userData.email} has to be added to the organization before accepting`);
    }

    const createdUser = await tx.user.create({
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
    logger.info(`[DEBUG] [acceptInvitation] Created new workspace user id=${createdUser.id}`);

    return createdUser;
  });
}

export function approveInvitationTx(self: InvitationService, invitationId: string, invitation: any) {
  return transaction(['Invitation', 'OrgMember'], 'approveInvitation: membership check and approval flag must commit atomically', self.prisma, async (tx) => {
    // Approval never adds a member: the owner or admin does that first.
    const member = await inWorkspace(['OrgMember'], 'invitation approval: an existing org member by email, beyond the approver\'s own row', currentWorkspaceScope(), async () =>
      await tx.orgMember.findUnique({
        where: { email: invitation.email.toLowerCase() },
        select: { orgId: true, leftAt: true },
      }),
    );
    if (!member || member.orgId !== invitation.orgId || member.leftAt) {
      throw new OrgMembershipError(`${invitation.email} has to be added to the organization first.`);
    }

    return tx.invitation.update({
      where: { id: invitationId },
      data: { isOrgApproved: true },
    });
  });
}
