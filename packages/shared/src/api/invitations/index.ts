import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../enc-contracts/unreadable-string.js';

// ─── Invitations (/invitations/...): accept only. The caller's identity is the pending-login ───
// ─── cookie (xyne_pending_auth), not a session, so the route is public. Verify, create, ───────
// ─── approve, reject and provision-org are not here. ─────────────────────────────────────────

/** `/invitations`: accepting an invitation. */
const dateish = z.union([z.date(), z.string()]);
const invitationSummary = z.object({ id: z.string(), email: z.string(), role: z.string(), workspaceId: z.string(), invitedAt: dateish });
const id = z.object({ id: z.string().min(1) });
const required = z.string().refine((value) => value.trim() !== '', 'orgName, workspaceName, and ownerEmail are required');

export const invitations = route('/invitations', {
  accept: {
    method: 'POST',
    path: '/:id/accept',
    params: z.object({ id: z.string() }),
    response: z.object({
      success: z.literal(true),
      workspaceId: z.string(),
      email: z.string(),
      name: z.string(),
      picture: z.string(),
      redirectPath: z.string().nullable(),
    }),
  },
  /** 404 unknown, 410 accepted or expired (`valid: false`). Never returns internal ids or the invited email. */
  verify: {
    method: 'GET',
    path: '/:id/verify',
    params: id,
    response: z.object({
      valid: z.literal(true),
      invitation: z.object({
        /** Set when the pending-auth cookie is present: whether it is the invited address. */
        emailMatchesSession: z.boolean().optional(),
        role: z.string(),
        workspaceName: z.string().optional(),
        entityType: z.string().optional(),
        entityTitle: unreadableString().nullable(),
        pendingApproval: z.boolean(),
      }),
    }),
  },
  /**
 * Admins invite any role; members invite members only; guests invite no one. The fields are
 * checked by the controller (its messages are shown to the user). Answers 201.
 */
  create: {
    method: 'POST',
    path: '',
    body: z.object({
      email: z.string().optional(),
      role: z.string().optional(),
      workspaceId: z.string().optional(),
      entityId: z.string().optional(),
      entityType: z.string().optional(),
      channelId: z.string().optional(),
    }),
    /** `pendingApproval`: the email goes out only once an org admin approves. */
    response: z.object({ success: z.literal(true), pendingApproval: z.boolean().optional(), invitation: invitationSummary }),
  },
  /** Org admins only. */
  pendingApprovals: {
    method: 'GET',
    path: '/pending-approvals',
    query: z.object({ orgId: z.string().optional() }),
    response: z.object({
      invitations: z.array(
        z.object({
          id: z.string(),
          email: z.string(),
          role: z.string(),
          workspaceName: z.string().nullable(),
          invitedAt: dateish,
          createdAt: dateish,
          invitedByName: z.string().nullable(),
          invitedByEmail: z.string().nullable(),
          isOrgApproved: z.boolean().nullable(),
          inviteEmailSentAt: dateish.nullable(),
        }),
      ),
    }),
  },
  /** Org admins only. 502 (`emailSent: false`) when the email fails; approving again resends it. */
  approve: {
    method: 'POST',
    path: '/:id/approve',
    params: id,
    response: z.object({ success: z.literal(true), emailSent: z.literal(true) }),
  },
  /** Org admins only: deletes a pending invite. */
  reject: { method: 'POST', path: '/:id/reject', params: id, response: z.object({ success: z.literal(true) }) },
  /** Admin, and only when org creation is enabled: a new org, workspace and owner invitation. Answers 201. */
  provisionOrg: {
    method: 'POST',
    path: '/provision-org',
    body: z.object({ orgName: required, workspaceName: required, ownerEmail: required }),
    response: z.object({ success: z.literal(true), orgId: z.string(), workspaceId: z.string(), invitationId: z.string() }),
  },
});
