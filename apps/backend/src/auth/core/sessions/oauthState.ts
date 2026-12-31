import crypto from 'crypto';
import { logger } from '@/utils/logger';

export type OAuthProvider = 'google' | 'microsoft';

interface OAuthState {
  state: string;
  platform: 'web' | 'electron' | 'mobile';
  provider?: OAuthProvider;
  codeChallenge?: string;
  createdAt: number;
  redirectTo?: string;
  invitationId?: string;
  enterpriseLogin?: boolean;
  flowId?: string;
}

/** Short non-reversible label for a state value, safe to log. */
export function stateHash(state: string): string {
  return crypto.createHash('sha256').update(state).digest('hex').slice(0, 12);
}

class OAuthStateService {
  private readonly STATE_PREFIX = 'oauth:state:';
  private readonly CODE_PREFIX = 'oauth:code:';
  private readonly STATE_TTL = 600;
  private readonly CODE_TTL = 600;

  async generateState(
    platform: 'web' | 'electron' | 'mobile',
    codeChallenge?: string,
    redirectTo?: string,
    provider: OAuthProvider = 'google',
    invitationId?: string,
    enterpriseLogin?: boolean,
    flowId?: string,
  ): Promise<string> {
    const { redisService } = await import('@/services/redisService');
    const client = redisService.getClient();

    const state = crypto.randomBytes(32).toString('base64url');

    const stateData: OAuthState = {
      state,
      platform,
      provider,
      codeChallenge,
      createdAt: Date.now(),
      ...(redirectTo !== undefined ? { redirectTo } : {}),
      ...(invitationId ? { invitationId } : {}),
      ...(enterpriseLogin ? { enterpriseLogin } : {}),
      ...(flowId ? { flowId } : {}),
    };

    await client.setex(
      `${this.STATE_PREFIX}${state}`,
      this.STATE_TTL,
      JSON.stringify(stateData)
    );

    logger.info(`OAuth state created: ${stateHash(state)} (platform: ${platform}, flowId: ${flowId ?? 'none'})`);
    return state;
  }

  async validateState(state: string, deleteAfterValidation = true): Promise<OAuthState | null> {
    const { redisService } = await import('@/services/redisService');
    const client = redisService.getClient();
    const key = `${this.STATE_PREFIX}${state}`;

    const data = await client.get(key);

    if (!data) {
      logger.warn(`OAuth state not found or expired: ${stateHash(state)}`);
      return null;
    }

    if (deleteAfterValidation) {
      await client.del(key);
    }

    const stateData = JSON.parse(data) as OAuthState;
    logger.info(`OAuth state validated: ${stateHash(state)} (platform: ${stateData.platform}, flowId: ${stateData.flowId ?? 'none'}, deleted: ${deleteAfterValidation})`);
    return stateData;
  }

  async deleteState(state: string): Promise<void> {
    const { redisService } = await import('@/services/redisService');
    const client = redisService.getClient();
    const key = `${this.STATE_PREFIX}${state}`;
    await client.del(key);
    logger.info(`OAuth state deleted: ${stateHash(state)}`);
  }

  async markCodeAsUsed(code: string): Promise<void> {
    const { redisService } = await import('@/services/redisService');
    const client = redisService.getClient();

    await client.setex(
      `${this.CODE_PREFIX}${code}`,
      this.CODE_TTL,
      'used'
    );

    logger.info('OAuth code marked as used');
  }

  async isCodeUsed(code: string): Promise<boolean> {
    const { redisService } = await import('@/services/redisService');
    const client = redisService.getClient();

    const exists = await client.exists(`${this.CODE_PREFIX}${code}`);
    return exists === 1;
  }
}

export const oauthStateServiceV2 = new OAuthStateService();
