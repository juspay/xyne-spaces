import type { AdminDateRange, AdminOrgScope } from '@/services/claw/clawAdminTypes';

export const pendingRequestsKey = (scope: AdminOrgScope): unknown[] => [
  'claw-admin-requests',
  scope,
];

export const adminAgentsKey = (userId: string, scope: AdminOrgScope): unknown[] => [
  'claw-admin-agents',
  userId,
  scope,
];

export const pendingRequestsPrefix = (): unknown[] => ['claw-admin-requests'];

export const adminAgentsPrefix = (userId: string): unknown[] => ['claw-admin-agents', userId];

export const adminUsageKey = (scope: AdminOrgScope, range: AdminDateRange): unknown[] => [
  'claw-admin-usage',
  scope,
  range,
];

export const adminAuditKey = (
  scope: AdminOrgScope,
  filters: { eventType: string; agentId: string; range: string; offset: number },
): unknown[] => ['claw-admin-audit', scope, filters];

export const adminScheduledKey = (
  scope: AdminOrgScope,
  filters: { status: string; agentSlug: string; jobUserId: string; offset: number },
): unknown[] => ['claw-admin-scheduled', scope, filters];

export const auditAgentOptionsKey = (userId: string): unknown[] => [
  'claw-admin-agent-options',
  userId,
];

export const mcpPublishKey = (): unknown[] => ['claw-admin-mcp-publish'];

export const sandboxEnvironmentRequestsPrefix = (): unknown[] => [
  'claw-admin-sandbox-environment-requests',
];

export const sandboxEnvironmentRequestsKey = (status: string): unknown[] => [
  'claw-admin-sandbox-environment-requests',
  status,
];

export const sandboxEnvironmentRequestKey = (requestId: string): unknown[] => [
  'claw-admin-sandbox-environment-requests',
  'detail',
  requestId,
];

/** Under the requests' prefix: a request sent, approved or rejected changes which orgs have a token. */
export const sandboxOrgTokensKey = (): unknown[] => [
  'claw-admin-sandbox-environment-requests',
  'org-tokens',
];

export const sandboxOrgsKey = (repos: string, forEdit: boolean): unknown[] => [
  'claw-admin-sandbox-environment-requests',
  'orgs',
  forEdit,
  repos,
];

/** A profile as its change starts from; a request sent or approved changes it. */
export const sandboxProfileToEditKey = (key: string): unknown[] => [
  'claw-admin-sandbox-environment-requests',
  'profile',
  key,
];

/** What each repository of a profile's sandboxes may do (the Admin Panel's view of it); an approval changes it. */
export const sandboxProfileAccessKey = (key: string): unknown[] => [
  'claw-admin-sandbox-environment-requests',
  'profile-access',
  key,
];

export const sandboxEnvironmentOptionsKey = (): unknown[] => [
  'claw-admin-sandbox-environment-options',
];

export const workflowRequestsKey = (scope: AdminOrgScope): unknown[] => [
  'claw-admin-workflow-requests',
  scope,
];

export const platformAdminsKey = (): unknown[] => ['claw-admin-platform-admins'];

export const globalMcpKey = (): unknown[] => ['claw-admin-global-mcp'];

export const credentialFieldsKey = (): unknown[] => ['claw-admin-credential-fields'];

export const slackStatusesKey = (orgIds: readonly string[]): unknown[] => [
  'claw-admin-slack-statuses',
  orgIds,
];
