import type { UnreadableString } from '@xyne/shared';
import { config } from '@/config/env';
import { sendExternal } from '@/services/encryption/egress';
import { logger } from '@/utils/logger';

export interface ClawSyncOrgPayload {
  spacesOrgId: string;
  name: string;
  description?: string | null;
  createdBySpacesUserId?: string | null;
  status?: string;
}

export interface ClawSyncWorkspacePayload {
  spacesWorkspaceId: string;
  spacesOrgId: string;
  name?: string | null;
  orgName?: string | null;
  /** The workspace description (sealed): opened only by the egress gateway. */
  description?: UnreadableString | null;
  createdBySpacesUserId?: string | null;
  status?: string;
}

export interface ClawSyncUserPayload {
  spacesUserId: string;
  spacesWorkspaceId: string;
  spacesOrgId: string;
  /** Stable identity for one person within a Spaces organization. */
  spacesOrgMemberId: string;
  email: string;
  name: string;
  role?: string | null;
  workspaceName?: string | null;
  orgName?: string | null;
  createdBySpacesUserId?: string | null;
  status?: string;
  grantClawAdmin?: boolean;
}

export class ClawSpacesSyncError extends Error {
  statusCode?: number;
  retryable: boolean;

  constructor(
    message: string,
    options: { statusCode?: number; retryable: boolean; cause?: unknown },
  ) {
    super(message);
    this.name = 'ClawSpacesSyncError';
    this.statusCode = options.statusCode;
    this.retryable = options.retryable;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

class ClawSpacesSyncClient {
  async syncOrg(payload: ClawSyncOrgPayload): Promise<unknown> {
    return this.post('/org', payload);
  }

  async syncWorkspace(payload: ClawSyncWorkspacePayload): Promise<unknown> {
    return this.post('/workspace', payload, payload.spacesWorkspaceId);
  }

  async syncUser(payload: ClawSyncUserPayload): Promise<unknown> {
    return this.post('/user', payload);
  }

  /**
   * POST to claw-auth's spaces-sync API: through the egress gateway's claw-spaces target when it
   * is on (a sealed value in the payload is opened only there), direct otherwise.
   */
  private async post(path: string, payload: unknown, workspaceId?: string): Promise<unknown> {
    const baseUrl = config.aiProvisioning.xyneClawAuthInternalUrl.replace(/\/+$/, '');
    if (!baseUrl) {
      throw new ClawSpacesSyncError('XYNE_CLAW_AUTH_INTERNAL_URL is not configured', {
        retryable: false,
      });
    }

    if (!config.aiProvisioning.s2sKey) {
      throw new ClawSpacesSyncError('XYNE_CLAW_S2S_KEY is not configured', {
        retryable: false,
      });
    }

    const clawPath = `/claw/api/v1/internal/spaces-sync${path}`;
    try {
      const response = await sendExternal({
        operation: `claw-spaces-sync${path}`,
        inCluster: true,
        direct: { url: `${baseUrl}${clawPath}`, headers: { 'x-s2s-key': config.aiProvisioning.s2sKey } },
        body: payload,
        ...(workspaceId ? { workspaceId } : {}),
        timeoutMs: config.aiProvisioning.requestTimeoutMs,
      });

      const responseBody = response.body;
      if (response.status < 200 || response.status >= 300) {
        throw new ClawSpacesSyncError(
          `Claw spaces sync ${path} failed with ${response.status}: ${this.summarizeBody(responseBody)} request=${this.summarizePayload(payload)}`,
          {
            statusCode: response.status,
            retryable: response.status === 502 || response.status >= 500,
          },
        );
      }

      if (this.isFailureBody(responseBody)) {
        throw new ClawSpacesSyncError(
          `Claw spaces sync ${path} returned success=false: ${this.summarizeBody(responseBody)} request=${this.summarizePayload(payload)}`,
          { statusCode: response.status, retryable: false },
        );
      }

      return responseBody;
    } catch (error) {
      if (error instanceof ClawSpacesSyncError) {
        throw error;
      }

      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logger.error('Claw spaces sync network failure', {
        path,
        url: `${baseUrl}/claw/api/v1/internal/spaces-sync${path}`,
        method: 'POST',
        payload: this.summarizePayload(payload),
        error: errorMessage,
      });

      throw new ClawSpacesSyncError(
        `Claw spaces sync ${path} request failed: ${errorMessage}`,
        { retryable: true, cause: error },
      );
    }
  }

  private summarizeBody(body: unknown): string {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    return raw.length > 500 ? `${raw.slice(0, 500)}...` : raw;
  }

  private summarizePayload(payload: unknown): string {
    if (!payload || typeof payload !== 'object') {
      return '{}';
    }

    const value = payload as Record<string, unknown>;
    const safePayload = {
      spacesOrgId: value.spacesOrgId,
      spacesWorkspaceId: value.spacesWorkspaceId,
      spacesUserId: value.spacesUserId,
      role: value.role,
      status: value.status,
      grantClawAdmin: value.grantClawAdmin,
    };

    return JSON.stringify(safePayload);
  }

  private isFailureBody(body: unknown): boolean {
    return (
      typeof body === 'object' &&
      body !== null &&
      'success' in body &&
      (body as { success?: unknown }).success === false
    );
  }
}

export const clawSpacesSyncClient = new ClawSpacesSyncClient();
