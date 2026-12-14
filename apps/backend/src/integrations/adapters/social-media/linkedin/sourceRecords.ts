import { ExternalSourcePlatform } from '@/integrations/core/types';
import { encrypt } from '@/services/encryptionService';

/** Decrypted shape of ExternalSource.credentials for a LinkedIn source. */
export interface LinkedInCredentials {
  accessToken: string;
  /** Epoch ms. */
  expiresAt: number;
  /** Only issued to apps LinkedIn has enabled for programmatic refresh. */
  refreshToken?: string;
  /** Epoch ms. */
  refreshTokenExpiresAt?: number;
  scope: string;
  memberUrn: string;
  organizationUrn: string;
}

export function buildLinkedInSourceRecords(params: {
  workspaceId: string;
  channelId: string;
  boardId: string;
  ownerUserId: string;
  credentials: Omit<LinkedInCredentials, 'organizationUrn'>;
  organizations: Array<{
    id: string;
    urn: string;
    name: string;
  }>;
}) {
  const connectedAt = new Date().toISOString();
  return params.organizations.map((organization) => ({
    name: `${ExternalSourcePlatform.LINKEDIN}-${organization.id}`,
    sourceType: ExternalSourcePlatform.LINKEDIN,
    displayName: organization.name,
    channelId: params.channelId,
    externalIdentifier: organization.urn,
    workspaceId: params.workspaceId,
    boardId: params.boardId,
    ownerUserId: params.ownerUserId,
    credentials: encrypt(
      JSON.stringify({ ...params.credentials, organizationUrn: organization.urn } satisfies LinkedInCredentials),
    ),
    lastSyncCursor: connectedAt,
  }));
}
