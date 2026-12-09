import { createId } from '@paralleldrive/cuid2';
import { OrgRole, ProjectType, WorkspaceRole } from '@xyne/shared';
import { api, UnreadableString } from '@xyne/spec';
import {
  countActiveUsersByEmail,
  deleteInvitationOrgWide,
  generateOrgMemberPasswordOrgWide,
  getInvitationByIdOrgWide,
  listPendingApprovalInvitations,
  markInvitationEmailSentOrgWide,
} from '@/bypassAcl/invitationApprovalServices';
import { createOwnerInvitation, syncAllBotUsersForNewWorkspace } from '@/bypassAcl/orgServices';
import { provisionOrgTx } from '@/bypassAcl/transactions/invitationController';
import { approveInvitationTx } from '@/bypassAcl/transactions/invitationService';
import { config } from '@/config/env';
import { DatabaseClient } from '@/database/client';
import { withWorkspaceScope } from '@/database/tenant/context';
import { ContractError, controller } from '@/framework/api';
import { PENDING_AUTH_COOKIE } from '@/services/accessTokenService';
import { aiProvisioningService } from '@/services/aiProvisioningService';
import { CacConfigService } from '@/services/cacConfigService';
import { getEncryptionProvider } from '@/services/encryption';
import { invitationService } from '@/services/invitationService';
import { isOrganizationPolicyError, organizationDomainService } from '@/services/organizationDomainService';
import { logger } from '@/utils/logger';
import { verifyPendingAuthToken } from '@/utils/pendingAuthToken';
import { adminOrOwner, orgCreationEnabled } from '@/framework/dashboardAccess';

/** Invitations (InvitationController before): no req/res, same answers. Accepting one stays untyped. */


/** The hostname of an Origin header value ("https://external.example.org" -> "external.example.org"). */
function extractDomainFromOrigin(origin: string): string | null {
  try {
    return new URL(origin).hostname;
  } catch {
    return null;
  }
}

/**
 * An invitation link, with the frontend URL resolved through CAC per domain:
 * 1. the domain of the request's Origin header;
 * 2. `frontend_url` in CAC (Superposition) for { domain }, so e.g. "example.org" can map to
 *    "https://app.example.org";
 * 3. without a CAC override, the Origin itself (domains where origin = frontend);
 * 4. without an Origin, SLACK_FRONTEND_URL.
 */
export async function buildInvitationLink(params: { origin: string | undefined; workspaceId: string; invitationId: string }): Promise<string> {
  const { origin, workspaceId, invitationId } = params;
  const domain = origin ? extractDomainFromOrigin(origin) : null;
  let baseUrl: string;
  if (domain) {
    const cacUrl = (await CacConfigService.fetch('frontend_url', { domain })) as string | null;
    baseUrl = (cacUrl || origin!).replace(/\/$/, '');
  } else {
    baseUrl = config.slackFrontendUrl.replace(/\/$/, '');
  }
  const path = `invite?workspaceId=${workspaceId}&invitationId=${invitationId}`;
  return `${baseUrl}/launch?path=${encodeURIComponent(path)}`;
}

const originOf = (headers: { origin?: string | string[] }) => (typeof headers.origin === 'string' ? headers.origin : undefined);

/** An organization policy error as it was answered: its status, message and code. */
function policyError(error: unknown): ContractError | undefined {
  if (!isOrganizationPolicyError(error)) return undefined;
  return new ContractError(error.statusCode, { error: error.message, code: error.code });
}

/** POST /invitations: answers 201. Admins invite any role; members invite members only. */
export const createInvitation = controller(api.invitations.create, async (input, reply) => {
    reply.status(201);
  let invitation: Awaited<ReturnType<typeof invitationService.createInvitation>> | null = null;
  try {
    const { email, role, workspaceId, entityId, entityType, channelId } = input.body;
    const invitedBy = input.user?.id;
    if (!invitedBy) throw new ContractError(401, { error: 'Unauthorized' });
    const inviterRole = input.user?.role;
    // Guests are scoped to a single channel/canvas: they cannot invite anyone.
    if (inviterRole === 'GUEST') throw new ContractError(403, { error: 'Guests cannot send invitations' });
    if (!email) throw new ContractError(400, { error: 'Email is required' });
    if (!workspaceId) throw new ContractError(400, { error: 'Workspace ID is required' });
    // The inviter must be in the target workspace (role and workspace come from the session).
    if (input.user?.workspaceId !== workspaceId) throw new ContractError(403, { error: 'Access denied - insufficient permissions' });
    // Non-admin members can only send MEMBER invitations; any other role (ADMIN, GUEST) is admin-only.
    const isWorkspaceAdmin = inviterRole === 'ADMIN' || inviterRole === 'OWNER';
    if (!isWorkspaceAdmin && (inviterRole !== WorkspaceRole.MEMBER || role !== WorkspaceRole.MEMBER)) {
      throw new ContractError(403, { error: 'Only workspace admins can send this invitation type' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    invitation = await invitationService.createInvitation({
      email: normalizedEmail,
      role: role as never,
      workspaceId,
      invitedBy,
      entityId,
      entityType: entityType as never,
      channelId,
    });
    const summary = {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      workspaceId: invitation.workspaceId,
      invitedAt: invitation.invitedAt,
    };

    // Pending approval sends the invite email only after an admin approves: no email here, and no
    // temp password (that's generated at approval).
    if (invitation.isOrgApproved === false) return { success: true as const, pendingApproval: true, invitation: summary };

    // A temp password only for brand-new invitees with no workspace access: existing users may
    // have set their own, and overwriting it would be destructive.
    const existingWorkspaceUsers = await DatabaseClient.getInstance().user.count({ where: { email: normalizedEmail, leftAt: null } });
    const tempPassword = existingWorkspaceUsers === 0 && role !== 'GUEST' ? await invitationService.generateOrgMemberPassword(normalizedEmail) : null;

    const publicInvitationId = invitation.invitationId || invitation.id;
    const invitationLink = await buildInvitationLink({ origin: originOf(input.headers), workspaceId, invitationId: publicInvitationId });
    if (config.env === 'development') {
      logger.info(`[InvitationController] DEV MODE — skipping email send. Invitation link for ${email}: ${invitationLink}`);
    } else {
      const emailResult = await invitationService.sendInvitationEmail({
        to: email,
        inviterName: input.user?.name || 'A team member',
        workspaceName: invitation.workspace?.name || 'the workspace',
        invitationLink,
        invitationId: publicInvitationId,
        tempPassword: tempPassword ?? undefined,
      });
      // If the email failed, the invitation goes too, to stay consistent.
      if (!emailResult.success) {
        await invitationService.deleteInvitation(invitation.id);
        invitation = null; // no double delete below
        throw new Error(`Failed to send invitation email: ${emailResult.error}`);
      }
    }
    // Email is out (or dev-skipped): stamp delivery so auto-approved invites don't show as
    // "Email failed to send" in the approval list.
    await markInvitationEmailSentOrgWide(invitation.id);
    return { success: true as const, invitation: summary };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    // Clean up the invitation if it was created but something went wrong.
    if (invitation) {
      try {
        await invitationService.deleteInvitation(invitation.id);
      } catch (deleteError) {
        logger.error('[InvitationController] Failed to clean up invitation after error:', deleteError);
      }
    }
    logger.error('[InvitationController] Failed to create invitation:', error);
    const policy = policyError(error);
    if (policy) throw policy;
    if (error instanceof Error) throw new ContractError(error.message.includes('already exists') ? 409 : 400, { error: error.message });
    throw new ContractError(500, { error: 'Failed to create invitation' });
  }
});

/**
 * GET /invitations/:id/verify (public). The only credential is the invitation token in the URL,
 * so the answer is what the accept screen needs: role, workspace name, entity title, and whether
 * the pending-auth cookie (if any) is the invited address. Internal ids and the invited email are
 * never returned.
 */
export const verifyInvitation = controller(api.invitations.verify, async (input) => {
  try {
    // By invitationId (the public token), not the internal id.
    const invitation = await invitationService.getInvitationByInvitationId(input.params.id);
    if (!invitation) throw new ContractError(404, { valid: false, error: 'Invitation not found' });
    if (invitation.acceptedAt) {
      throw new ContractError(410, { valid: false, error: 'Invitation has already been accepted', acceptedAt: invitation.acceptedAt });
    }
    if (invitation.expiredAt && new Date(invitation.expiredAt) < new Date()) {
      throw new ContractError(410, { valid: false, error: 'Invitation has expired', expiredAt: invitation.expiredAt });
    }

    let entityType: string | undefined;
    // A canvas title is sealed; channel and project names are boxed too so the one contract field
    // (unreadableString) carries every kind of entity title.
    let entityTitle: UnreadableString | null = null;
    if (invitation.entityType && invitation.entityId) {
      entityType = invitation.entityType;
      const prisma = DatabaseClient.getInstance();
      if (invitation.entityType === 'CANVAS') {
        entityTitle = (await prisma.canvas.findUnique({ where: { id: invitation.entityId }, select: { title: true } }))?.title ?? null;
      } else if (invitation.entityType === 'CHANNEL') {
        const name = (await prisma.channel.findUnique({ where: { id: invitation.entityId }, select: { name: true } }))?.name;
        entityTitle = name != null ? UnreadableString.make(name) : null;
      } else if (invitation.entityType === 'PROJECT') {
        const name = (await prisma.project.findUnique({ where: { id: invitation.entityId }, select: { name: true } }))?.name;
        entityTitle = name != null ? UnreadableString.make(name) : null;
      }
    }

    // Compared server-side, so the client never needs the invited address for its email-match guard.
    const pendingAuth = input.cookies[PENDING_AUTH_COOKIE];
    const sessionEmail = pendingAuth ? (verifyPendingAuthToken(pendingAuth)?.email ?? null) : null;
    const emailMatchesSession = sessionEmail ? sessionEmail.toLowerCase() === invitation.email.toLowerCase() : undefined;
    return {
      valid: true as const,
      invitation: {
        emailMatchesSession,
        role: invitation.role,
        workspaceName: invitation.workspace?.name,
        entityType,
        entityTitle,
        pendingApproval: invitation.isOrgApproved === false,
      },
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[InvitationController] Failed to verify invitation:', error);
    throw new ContractError(500, { error: 'Failed to verify invitation' });
  }
});

/** An active org ADMIN/OWNER of the org. */
function isOrgAdmin(callerEmail: string, orgId: string): Promise<boolean> {
  return withWorkspaceScope(async () => {
    const orgMember = await DatabaseClient.getInstance().orgMember.findFirst({
      where: { email: callerEmail.toLowerCase(), orgId, leftAt: null, role: { in: [OrgRole.ADMIN, OrgRole.OWNER] } },
      select: { memberId: true },
    });
    return !!orgMember;
  });
}

/** GET /invitations/pending-approvals?orgId= : invites waiting for an org admin. */
export const pendingApprovals = controller(api.invitations.pendingApprovals, async (input) => {
  try {
    const orgId = input.query.orgId ?? '';
    if (!orgId) throw new ContractError(400, { error: 'orgId is required' });
    if (!(await isOrgAdmin(input.user?.email ?? '', orgId))) throw new ContractError(403, { error: 'Only organization admins can review invitations' });
    // Org-wide read: the invite may live in any workspace of the org.
    const { invitations, inviterById } = await listPendingApprovalInvitations(orgId);
    return {
      invitations: invitations.map((invitation) => ({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        workspaceName: invitation.workspace?.name ?? null,
        invitedAt: invitation.invitedAt,
        createdAt: invitation.createdAt,
        invitedByName: inviterById.get(invitation.invitedBy)?.name ?? null,
        invitedByEmail: inviterById.get(invitation.invitedBy)?.email ?? null,
        isOrgApproved: invitation.isOrgApproved,
        inviteEmailSentAt: invitation.inviteEmailSentAt,
      })),
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[InvitationController] Failed to list pending invitations:', error);
    throw new ContractError(500, { error: 'Failed to list pending invitations' });
  }
});

/**
 * POST /invitations/:id/approve: approves a pending invite, creates the org member and sends the
 * email. On an approved invite whose email failed, it sends the email again (502 if it fails again).
 */
export const approveInvitation = controller(api.invitations.approve, async (input) => {
  try {
    // Org-wide read: the invite may live in any workspace of the org.
    const invitation = await getInvitationByIdOrgWide(input.params.id);
    if (!invitation) throw new ContractError(404, { error: 'Invitation not found' });
    // null = never went through approval; false = pending; true = approved (email retry).
    if (invitation.isOrgApproved === null) throw new ContractError(400, { error: 'Invitation is not pending approval' });
    // Approved and emailed: approving again would send a duplicate email.
    if (invitation.isOrgApproved === true && invitation.inviteEmailSentAt) throw new ContractError(400, { error: 'Invitation email has already been sent' });
    if (invitation.acceptedAt) throw new ContractError(400, { error: 'Invitation has already been accepted' });
    if (invitation.expiredAt && invitation.expiredAt < new Date()) throw new ContractError(400, { error: 'Invitation has expired' });
    if (!invitation.orgId) throw new ContractError(400, { error: 'Invitation has no organization to approve into' });
    if (!(await isOrgAdmin(input.user?.email ?? '', invitation.orgId))) {
      throw new ContractError(403, { error: 'Only organization admins can approve invitations' });
    }

    // Seats may have changed since the invite was created (assertOrgMemberLimit counts every seat in the org).
    await organizationDomainService.assertOrgMemberLimit(invitation.orgId, invitation.email);
    await approveInvitationTx(invitationService, invitation.id, invitation);

    // Approval creates the orgMember row (and its password): now the temp password (if needed) and the email.
    if (config.env === 'development') {
      logger.info(`[InvitationController] DEV MODE — approved invitation ${invitation.id} for ${invitation.email}, skipping email`);
      await markInvitationEmailSentOrgWide(invitation.id);
    } else {
      const existingWorkspaceUsers = await countActiveUsersByEmail(invitation.email);
      const tempPassword = existingWorkspaceUsers === 0 && invitation.role !== 'GUEST' ? await generateOrgMemberPasswordOrgWide(invitation.email) : null;
      const publicInvitationId = invitation.invitationId || invitation.id;
      const invitationLink = await buildInvitationLink({ origin: originOf(input.headers), workspaceId: invitation.workspaceId, invitationId: publicInvitationId });
      const emailResult = await invitationService.sendInvitationEmail({
        to: invitation.email,
        inviterName: input.user?.name || 'A team member',
        workspaceName: invitation.workspace?.name || 'the workspace',
        invitationLink,
        invitationId: publicInvitationId,
        tempPassword: tempPassword ?? undefined,
      });
      if (!emailResult.success) {
        logger.error(`[InvitationController] Approved invitation ${invitation.id} but email failed: ${emailResult.error}`);
        throw new ContractError(502, { error: 'Invite email failed to send. Click "Resend email" to try again.', emailSent: false });
      }
      // Email is out: the invite leaves the resend list.
      await markInvitationEmailSentOrgWide(invitation.id);
    }
    return { success: true as const, emailSent: true as const };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[InvitationController] Failed to approve invitation:', error);
    throw policyError(error) ?? new ContractError(400, { error: 'Failed to approve invitation' });
  }
});

/** POST /invitations/:id/reject: deletes a pending invite. */
export const rejectInvitation = controller(api.invitations.reject, async (input) => {
  try {
    // Org-wide read: the invite may live in any workspace of the org.
    const invitation = await getInvitationByIdOrgWide(input.params.id);
    if (!invitation) throw new ContractError(404, { error: 'Invitation not found' });
    if (invitation.isOrgApproved !== false) throw new ContractError(400, { error: 'Invitation is not pending approval' });
    if (!invitation.orgId) throw new ContractError(400, { error: 'Invitation has no organization' });
    if (!(await isOrgAdmin(input.user?.email ?? '', invitation.orgId))) {
      throw new ContractError(403, { error: 'Only organization admins can reject invitations' });
    }
    await deleteInvitationOrgWide(invitation.id);
    return { success: true as const };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[InvitationController] Failed to reject invitation:', error);
    throw new ContractError(400, { error: 'Failed to reject invitation' });
  }
});

/**
 * POST /invitations/provision-org (admin; only when org creation is enabled): a new org and
 * workspace, the owner added by email, and their invitation. The database steps run in one
 * transaction; if the email fails, everything created is removed again. Answers 201.
 */
export const provisionOrg = controller(api.invitations.provisionOrg, { checks: { orgCreation: orgCreationEnabled(), admin: adminOrOwner() } }, async (input, reply) => {
    reply.status(201);
  let invitationId: string | null = null;
  try {
    const { orgName, workspaceName, ownerEmail } = input.body;
    const invitedBy = input.user!.id;
    // Only workspace admins/owners can provision organizations.
    const inviterRole = input.user?.role;
    if (inviterRole !== 'ADMIN' && inviterRole !== 'OWNER') throw new ContractError(403, { error: 'Only workspace admins can provision organizations' });

    const prisma = DatabaseClient.getInstance();
    const normalizedOwnerEmail = ownerEmail.trim().toLowerCase();
    await organizationDomainService.assertCanCreateOrgForEmail(normalizedOwnerEmail);

    // The owner email must not be an active member of ANY org, not just the caller's.
    const existingMembership = await withWorkspaceScope(() =>
      prisma.orgMember.findFirst({ where: { email: normalizedOwnerEmail, leftAt: null }, select: { orgId: true } }),
    );
    if (existingMembership) throw new ContractError(409, { error: `${ownerEmail.trim()} is already a member of an organisation` });

    const orgId = createId();
    try {
      await getEncryptionProvider().initializeOrg(orgId);
    } catch (error) {
      logger.error('Failed to initialize org encryption before invitation bootstrap', { orgId, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }

    // All creation steps in one transaction: rolled back on any failure.
    const { org, workspace } = await provisionOrgTx(prisma, orgId, orgName, invitedBy, workspaceName, normalizedOwnerEmail, input.user?.email);
    await organizationDomainService.createDomainMappingForOrg({ orgId: org.orgId, email: normalizedOwnerEmail, verifiedByUserId: invitedBy });
    // Every hardcoded bot into the new workspace.
    await syncAllBotUsersForNewWorkspace(workspace.id);

    // The invitation outside the transaction (it sends an email). As system: the new org is not the
    // caller's own, so the OrganizationsACL would filter out the org lookup inside createInvitation.
    const invitation = await createOwnerInvitation(normalizedOwnerEmail, workspace.id, invitedBy, org.orgId);
    invitationId = invitation.invitationId ?? invitation.id;
    const invitationLink = await buildInvitationLink({ origin: originOf(input.headers), workspaceId: workspace.id, invitationId });
    const emailResult = await invitationService.sendInvitationEmail({
      to: normalizedOwnerEmail,
      inviterName: input.user?.name ?? 'Administrator',
      workspaceName: workspaceName.trim(),
      invitationLink,
      invitationId,
    });

    if (!emailResult.success) {
      // Undo, newest first: invitation, domain mappings, org member, workspace-org link, DM
      // project, workspace users (bots included), workspace, organization.
      await invitationService.deleteInvitation(invitation.id);
      await prisma.organizationDomain.deleteMany({ where: { orgId: org.orgId } });
      await withWorkspaceScope(() => prisma.orgMember.delete({ where: { email: normalizedOwnerEmail } }));
      await prisma.workspaceOrganization.delete({ where: { orgId_workspaceId: { orgId: org.orgId, workspaceId: workspace.id } } });
      await prisma.project.deleteMany({ where: { workspaceId: workspace.id, type: ProjectType.DM } });
      await prisma.user.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.workspace.delete({ where: { id: workspace.id } });
      await prisma.organization.delete({ where: { orgId: org.orgId } });
      invitationId = null;
      throw new Error(`Failed to send invitation email: ${emailResult.error}`);
    }

    try {
      await aiProvisioningService.enqueueOrgSync(org.orgId);
      await aiProvisioningService.enqueueWorkspaceSync(workspace.id);
    } catch (error) {
      logger.error('[InvitationController] Failed to enqueue AI provisioning jobs', { orgId: org.orgId, workspaceId: workspace.id, error });
    }
    logger.info(`[InvitationController] Provisioned org=${org.orgId} workspace=${workspace.id} owner=${ownerEmail.trim()}`);
    return { success: true as const, orgId: org.orgId, workspaceId: workspace.id, invitationId };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[InvitationController] Failed to provision org:', error);
    if (isOrganizationPolicyError(error)) {
      throw new ContractError(error.statusCode, {
        error: error.message,
        code: error.code,
        ...(error instanceof Error && 'domain' in error ? { domain: error.domain } : {}),
        ...(error instanceof Error && 'existingOrg' in error ? { existingOrg: error.existingOrg } : {}),
      });
    }
    if (error instanceof Error) throw new ContractError(error.message.includes('already exists') ? 409 : 400, { error: error.message });
    throw new ContractError(500, { error: 'Failed to provision organisation' });
  }
});
