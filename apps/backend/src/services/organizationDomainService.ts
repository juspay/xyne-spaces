import { randomUUID } from 'crypto';
import { DatabaseClient } from '@/database/client';
import { assertOrgMemberLimitInWorkspace, findOrgMembershipOfEmail } from '@/bypassAcl/workspace/orgServices';
import { config } from '@/config/env';
import { extractEmailDomain, isDomainAllowlisted, isEmailDomainAllowed } from '@/services/emailDomainPolicy';
import { OrganizationDomainVerificationStatus } from '@xyne/shared';
import type { Db } from '@/database/db';
import { findOrgDomainMappingsForDomain, findEnterpriseWorkspacesOfOrg } from '@/bypassAcl/serviceLayerServices';

export interface ExistingOrganizationForDomain {
  orgId: string;
  name: string;
  description: string | null;
  domain: string;
  verificationStatus: string;
}

export interface ExistingEnterpriseWorkspaceForDomain extends ExistingOrganizationForDomain {
  workspaces: Array<{
    id: string;
    name: string;
  }>;
}

export class OrganizationDomainConflictError extends Error {
  readonly code = 'ORGANIZATION_DOMAIN_EXISTS';
  readonly statusCode = 409;

  constructor(
    readonly domain: string,
    readonly existingOrg: ExistingOrganizationForDomain,
  ) {
    super(
      `An organization already exists for ${domain}: ${existingOrg.name}. Ask an organization admin to invite you instead.`
    );
    this.name = 'OrganizationDomainConflictError';
  }
}

export class OrgMembershipError extends Error {
  readonly code = 'ORG_MEMBERSHIP';
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'OrgMembershipError';
  }

  static otherOrg(email: string): OrgMembershipError {
    return new OrgMembershipError(`${email} already belongs to another organization.`);
  }

  static removed(email: string): OrgMembershipError {
    return new OrgMembershipError(`${email} was removed from the organization and cannot join again.`);
  }
}

export class OrgMemberLimitError extends Error {
  readonly code = 'ORG_MEMBER_LIMIT_REACHED';
  readonly statusCode = 409;

  constructor(readonly orgId: string, readonly limit: number) {
    super(`This organization has reached the ${limit} user limit.`);
    this.name = 'OrgMemberLimitError';
  }
}

export class EmailDomainNotAllowedError extends Error {
  readonly code = 'EMAIL_DOMAIN_NOT_ALLOWED';
  readonly statusCode = 403;

  constructor(readonly domain: string | null) {
    super(`This email domain${domain ? ` (${domain})` : ''} is not allowed.`);
    this.name = 'EmailDomainNotAllowedError';
  }
}

export class OrganizationNameTakenError extends Error {
  readonly code = 'ORG_NAME_TAKEN';
  readonly statusCode = 409;

  constructor(readonly orgName: string) {
    super(`Organization with name "${orgName}" already exists. Please choose a different name.`);
    this.name = 'OrganizationNameTakenError';
  }
}

export function isOrganizationPolicyError(
  error: unknown,
): error is
  | OrganizationDomainConflictError
  | OrgMembershipError
  | OrgMemberLimitError
  | EmailDomainNotAllowedError
  | OrganizationNameTakenError {
  return (
    error instanceof OrganizationDomainConflictError ||
    error instanceof OrgMembershipError ||
    error instanceof OrgMemberLimitError ||
    error instanceof EmailDomainNotAllowedError ||
    error instanceof OrganizationNameTakenError
  );
}

export class OrganizationDomainService {
  private prisma: Db;
  private readonly orgMemberLimit = config.orgMemberLimit;

  constructor() {
    this.prisma = DatabaseClient.getInstance();
  }

  extractEmailDomain(email: string): string | null {
    return extractEmailDomain(email);
  }

  /** Only allowlisted domains are ever matched to, or mapped onto, an organization. */
  shouldLookupDomain(email: string): boolean {
    return isDomainAllowlisted(this.extractEmailDomain(email));
  }

  async assertCanCreateOrgForEmail(email: string): Promise<void> {
    if (!isEmailDomainAllowed(email)) {
      throw new EmailDomainNotAllowedError(this.extractEmailDomain(email));
    }

    const existingOrg = await this.findExistingOrgByEmailDomain(email);
    if (existingOrg) {
      throw new OrganizationDomainConflictError(existingOrg.domain, existingOrg);
    }
  }

  async findExistingOrgByEmailDomain(email: string): Promise<ExistingOrganizationForDomain | null> {
    const domain = this.extractEmailDomain(email);
    if (!domain || !this.shouldLookupDomain(email)) {
      return null;
    }

    // Runs before login and before an org exists: "which org claims this domain" is cross-tenant by nature.
    const { mappings, activeOrgs } = await findOrgDomainMappingsForDomain(domain);

    if (mappings.length === 0) {
      return null;
    }

    const activeOrgById = new Map(activeOrgs.map(org => [org.orgId, org]));

    for (const mapping of mappings) {
      const organization = activeOrgById.get(mapping.orgId);
      if (organization) {
        return {
          ...organization,
          domain: mapping.domain,
          verificationStatus: mapping.verificationStatus,
        };
      }
    }

    return null;
  }

  async findEnterpriseWorkspaceByEmailDomain(
    email: string,
  ): Promise<ExistingEnterpriseWorkspaceForDomain | null> {
    const existingOrg = await this.findExistingOrgByEmailDomain(email);
    if (!existingOrg) {
      return null;
    }

    const workspaces = await findEnterpriseWorkspacesOfOrg(existingOrg.orgId);

    if (workspaces.length === 0) {
      return null;
    }

    return {
      ...existingOrg,
      workspaces,
    };
  }

  async createDomainMappingForOrg(params: {
    orgId: string;
    email: string;
    verifiedByUserId?: string | null;
  }): Promise<void> {
    if (!this.shouldLookupDomain(params.email)) {
      return;
    }

    const domain = this.extractEmailDomain(params.email);
    if (!domain) {
      return;
    }

    const now = new Date();
    await this.prisma.organizationDomain.upsert({
      where: {
        orgId_domain: {
          orgId: params.orgId,
          domain,
        },
      },
      create: {
        id: randomUUID(),
        orgId: params.orgId,
        domain,
        verificationStatus: OrganizationDomainVerificationStatus.PENDING,
        verifiedAt: null,
        verifiedByUserId: params.verifiedByUserId ?? null,
        createdAt: now,
        updatedAt: now,
      },
      update: {
        updatedAt: now,
        verifiedByUserId: params.verifiedByUserId ?? undefined,
      },
    });
  }

  // One email has one org membership record, for good. An org owner or admin creates it; nothing
  // moves it to another org or brings it back after removal.

  /** Before adding a member: the email must have no record at all. */
  async assertCanAddOrgMember(email: string, orgId: string): Promise<void> {
    const member = await findOrgMembershipOfEmail(this.prisma, email);
    if (!member) return;
    if (member.orgId !== orgId) throw OrgMembershipError.otherOrg(email);
    if (member.leftAt) throw OrgMembershipError.removed(email);
    throw new OrgMembershipError(`${email} is already a member of this organization.`);
  }

  /** Before inviting or accepting: the email must be a current member of the workspace's org. */
  async assertActiveOrgMember(email: string, orgId: string): Promise<void> {
    const member = await findOrgMembershipOfEmail(this.prisma, email);
    if (!member) {
      throw new OrgMembershipError(`${email} is not a member of this organization. An owner or admin has to add them first.`);
    }
    if (member.orgId !== orgId) throw OrgMembershipError.otherOrg(email);
    if (member.leftAt) throw OrgMembershipError.removed(email);
  }

  /** At sign-in: someone removed from their org stays out. */
  async assertNotRemovedFromOrg(email: string): Promise<void> {
    const member = await findOrgMembershipOfEmail(this.prisma, email);
    if (member?.leftAt) throw OrgMembershipError.removed(email);
  }

  async assertOrgMemberLimit(orgId: string, email?: string): Promise<void> {
    // Counts every seat in the org, not just the caller's own, so it runs above the caller's own scope.
    return assertOrgMemberLimitInWorkspace(this.prisma, this.orgMemberLimit, orgId, email);
  }
}

export const organizationDomainService = new OrganizationDomainService();
