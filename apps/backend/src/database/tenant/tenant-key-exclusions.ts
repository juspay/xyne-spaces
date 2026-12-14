import type { Prisma } from '@prisma/client';

export const TENANT_KEY_EXCLUDED_MODELS = [
  'WorkflowMapping',
  'Resource',
  'AiProvisioningStatus',
  'CanvasCommentThread',
  'CanvasComment',
  'LookupValue',
  'Merchant',
  'ActivityAlias',
  'AvailableAppPermission',
  'TeamIntelligenceIngestionBatchV2',
  'TeamIntelligenceUserIngestionV2',
  'TeamIntelligenceTeamSummaryV2',
  'TeamIntelligenceOrgSummaryV2',
  'DoclingAsyncFile',
  'DoclingAsyncPart',
  'ConnectGroup',
] as const satisfies readonly Prisma.ModelName[];

/**
 * Models with a non-null orgId and no workspaceId. When no table ACL applies (bypassAcl), the
 * ACL extension scopes them to the caller's org — only when the model is listed here AND its
 * Prisma metadata agrees.
 */
export const ORG_SCOPED_MODELS = [
  'Organization',
  'Workspace',
  'OrgMember',
  'OrgMemberCredential',
  'OrganizationDomain',
  'OrgLLMServiceAccountCredential',
  'ClawUserBinding',
  'AuthSession',
] as const satisfies readonly Prisma.ModelName[];
