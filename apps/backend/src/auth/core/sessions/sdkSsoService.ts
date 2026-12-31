/**
 * SDK SSO Service - Redis-based device flow for SDK authentication.
 *
 * Implements the OAuth 2.0 Device Authorization Grant (RFC 8628) pattern:
 * 1. SDK calls init → gets device_code + user_code
 * 2. User visits the verification URL, logs in, approves
 * 3. SDK polls with device_code → gets the user's session cookie when approved
 *
 * The session handed out is the same `xyne_ws_<workspaceId>_token` JWT the
 * dashboard runs on, so `/api/sdk` authenticates it with the ordinary
 * `authMiddleware` — there is no SDK-specific credential on ordinary calls.
 *
 * Every approved sign-in gets an `auth_sessions` row of its own (platform `sdk`),
 * and the session JWT names it (`sid`), so the session can be revoked. The JWT
 * is minted when the poll collects it, never stored. A client that asks for one
 * at init also gets a refresh token, and its row lives as long as a browser
 * login. `refresh` trades it for a new JWT and a new refresh token (rotation);
 * see `refresh` for reuse detection and the grace window that lets several
 * local processes share one sign-in.
 *
 * The weakness of this flow is phishing (RFC 8628 §5.4): anyone can start a
 * request and send the approval link to someone else. The defence is the user
 * code — short enough to read, shown in the requester's terminal, and on the
 * consent page next to where the request came from — so the person approving
 * can check the request is their own.
 *
 * Device-flow state is stored in Redis with a 5-minute TTL; the refresh
 * session is an `auth_sessions` row.
 */

import { getLastWorkspaceAccessForRefreshData } from '@/bypassAcl/appCoreServices';
import {
  getSdkSsoRefreshUserData,
  getSdkSsoSessionByTokenData,
  getSdkSsoSignedInUserData,
} from '@/bypassAcl/sdkSsoServices';
import crypto from 'crypto';
import { Platform, UserStatus } from '@xyne/shared';
import { redisService } from '@/services/redisService';
import { authSessionService, AuthSessionRevokeReason, AuthSessionStatus } from '@/auth/core/sessions/authSessionService';
import { mintAccessToken } from './accessTokenService';
import { userActivityTrackingService } from '@/services/userActivityTrackingService';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { isEmailDomainAllowed } from '@/services/emailDomainPolicy';

/**
 * Marks an auth session minted by Xyne SSO for the Spaces SDK, MCP or CLI. Its
 * `refreshToken` is this prefix plus the SHA-256 of a refresh token we issued
 * (the browser flow stores a bare SHA-256 of the `xs` cookie), so the two can
 * never collide and a browser `xs` can never be presented as an SDK token.
 */
export const SDK_SSO_REFRESH_TOKEN_PREFIX = 'sdk_sso:';

/** TTL for device authorization requests (5 minutes) */
const DEVICE_AUTH_TTL_SECONDS = 300;

/** Prefix for device code keys */
const DEVICE_KEY_PREFIX = 'sdk:sso:device:';

/** Prefix for user code lookup keys */
const USER_CODE_KEY_PREFIX = 'sdk:sso:usercode:';

/**
 * User-code alphabet: consonants only, per RFC 8628 §6.1 — no vowels (so no
 * words), and none of the easily confused 0/O, 1/I/L. Eight of the 19 give
 * 19^8 ≈ 1.7×10^10 codes, far beyond what can be guessed in 5 minutes.
 */
const USER_CODE_ALPHABET = 'BCDFGHJKMNPQRSTVWXZ';
const USER_CODE_LENGTH = 8;

/** Prefix for a rotated refresh token's grace record (see `refresh`). */
const ROTATED_KEY_PREFIX = 'sdk:sso:rotated:';

/** Prefix for a spent refresh token, kept to detect reuse (see `refresh`). */
const SPENT_KEY_PREFIX = 'sdk:sso:spent:';

/**
 * How long a refresh token that has just been rotated still answers, with the
 * pair it was rotated to. Covers two local processes sharing one sign-in that
 * refresh at the same moment.
 */
const ROTATION_GRACE_SECONDS = 30;

/** How long a refresh waits for a concurrent one with the same token to finish. */
const ROTATION_WAIT_MS = 5_000;
const ROTATION_POLL_MS = 100;

/** Longest user-agent kept for display on the consent page. */
const MAX_USER_AGENT_LENGTH = 300;

/**
 * Decide a pending request: compare-and-set on the device key. Only a request
 * still `pending` is replaced, keeping its remaining TTL, so of two approvers
 * racing on the same link exactly one wins. Returns 1 if this call decided it.
 */
const DECIDE_LUA = `
  local value = redis.call('GET', KEYS[1])
  if not value then return 0 end
  local ok, request = pcall(cjson.decode, value)
  if not ok or request.status ~= 'pending' then return 0 end
  local ttl = redis.call('PTTL', KEYS[1])
  if ttl <= 0 then return 0 end
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ttl)
  return 1
`;

/**
 * Read a request for polling, deleting it in the same step once it is decided,
 * so two concurrent polls cannot both receive the session. A pending request is
 * left in place.
 */
const TAKE_LUA = `
  local value = redis.call('GET', KEYS[1])
  if not value then return nil end
  local ok, request = pcall(cjson.decode, value)
  if ok and request.status ~= 'pending' then redis.call('DEL', KEYS[1]) end
  return value
`;

/** Status of a device authorization request */
export type DeviceAuthStatus = 'pending' | 'approved' | 'denied';

/** Who approved a request: all the device-flow record holds until the poll mints the session. */
export interface SdkSsoApproval {
  userId: string;
  workspaceId: string;
}

/** A session issued to the SDK */
export interface SdkSsoSession {
  userId: string;
  workspaceId: string;
  /** Session JWT — the value of the `xyne_ws_<workspaceId>_token` cookie */
  token: string;
  /** When the token expires, in epoch milliseconds */
  expiresAt: number;
}

/** A refresh token and the session it renews, issued alongside an `SdkSsoSession`. */
export interface SdkSsoRefreshGrant {
  refreshToken: string;
  /** When the refresh token, and so the sign-in, ends, in epoch milliseconds */
  refreshExpiresAt: number;
}

/**
 * What starting a session hands back: an access token for the new auth session (with its
 * `sid`), and a refresh token when the client asked for one.
 */
export interface SdkSsoSessionStart {
  token: string;
  /** When `token` expires, in epoch milliseconds */
  expiresAt: number;
  refresh?: SdkSsoRefreshGrant;
}

/** What a refresh hands back: a new session and the refresh token that replaces the old one. */
export type SdkSsoRefreshedSession = SdkSsoSession & SdkSsoRefreshGrant;

export type SdkSsoRefreshResult =
  | { status: 'refreshed'; session: SdkSsoRefreshedSession }
  /** Unknown, expired, revoked or reused: the client has to sign in again */
  | { status: 'invalid' }
  /** A concurrent refresh with the same token did not finish in time: retry */
  | { status: 'busy' };

/** Where a request was started from, shown on the consent page. */
export interface DeviceAuthOrigin {
  ip: string | null;
  userAgent: string | null;
}

/** Data stored for a device authorization request */
export interface DeviceAuthRequest {
  userCode: string;
  status: DeviceAuthStatus;
  createdAt: number;
  origin: DeviceAuthOrigin;
  refresh?: boolean;
  /** Populated on approval. Never a token: the poll mints that. */
  approval?: SdkSsoApproval;
}

/** Result of initiating device flow */
export interface DeviceFlowInitResult {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  verificationUrlComplete: string;
  expiresIn: number;
  interval: number;
}

/** Result of polling for authorization */
export interface DeviceFlowPollResult {
  status: 'pending' | 'approved' | 'denied' | 'expired';
  approval?: SdkSsoApproval;
  /** Whether the client asked for a refresh token; see `DeviceAuthRequest.refresh` */
  refresh?: boolean;
}

/**
 * `ABCD-EFGH` form of a user code, from anything a person might type or a URL
 * might carry: case and separators are ignored. Null if it cannot be one.
 */
export function normalizeUserCode(raw: string): string | null {
  const chars = raw.toUpperCase().replace(/[^A-Z]/g, '');
  if (chars.length !== USER_CODE_LENGTH || [...chars].some((c) => !USER_CODE_ALPHABET.includes(c))) {
    return null;
  }
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

function hashRefreshToken(refreshToken: string): string {
  return crypto.createHash('sha256').update(refreshToken).digest('hex');
}

/** What `auth_sessions.refreshToken` holds for an SDK refresh token: never the token itself. */
function storedRefreshToken(hash: string): string {
  return `${SDK_SSO_REFRESH_TOKEN_PREFIX}${hash}`;
}

function newRefreshToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * The key a rotation's grace record is sealed under: derived from the refresh token it
 * answers, which Redis never holds (its key names only the token's hash).
 */
function rotationKey(refreshToken: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', refreshToken, Buffer.alloc(0), 'sdk-sso-rotation/v1', 32));
}

/** The pair a token was rotated to, sealed with AES-256-GCM for its grace record. */
function sealRotation(refreshToken: string, session: SdkSsoRefreshedSession): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', rotationKey(refreshToken), iv);
  const sealed = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64');
}

/** `sealRotation`, opened. Null if it does not open with this token. */
function openRotation(refreshToken: string, sealed: string): SdkSsoRefreshedSession | null {
  try {
    const raw = Buffer.from(sealed, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', rotationKey(refreshToken), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const opened = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    return JSON.parse(opened) as SdkSsoRefreshedSession;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function generateUserCode(): string {
  const chars = Array.from(
    { length: USER_CODE_LENGTH },
    () => USER_CODE_ALPHABET[crypto.randomInt(USER_CODE_ALPHABET.length)],
  ).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

class SdkSsoService {
  /**
   * Hash a device code for storage (we store hash, return original to SDK)
   */
  private hashDeviceCode(deviceCode: string): string {
    return crypto.createHash('sha256').update(deviceCode).digest('hex');
  }

  /**
   * Initiate the device authorization flow.
   * Returns codes for the SDK to display to the user.
   */
  async initiateDeviceFlow(
    baseUrl: string,
    origin: DeviceAuthOrigin,
    options: { refresh: boolean } = { refresh: false },
  ): Promise<DeviceFlowInitResult> {
    const deviceCode = crypto.randomUUID();
    const deviceCodeHash = this.hashDeviceCode(deviceCode);

    // Claim a user code (user code → device code hash). The code space is
    // small enough that a live collision is possible, so claim with NX and
    // draw again rather than overwrite someone else's pending request.
    let userCode: string | null = null;
    for (let attempt = 0; attempt < 5 && !userCode; attempt++) {
      const candidate = generateUserCode();
      const claimed = await redisService.set(
        `${USER_CODE_KEY_PREFIX}${candidate}`,
        deviceCodeHash,
        DEVICE_AUTH_TTL_SECONDS,
        true
      );
      if (claimed) userCode = candidate;
    }
    if (!userCode) {
      throw new Error('Could not allocate an SDK SSO user code');
    }

    const authRequest: DeviceAuthRequest = {
      userCode,
      status: 'pending',
      createdAt: Date.now(),
      refresh: options.refresh,
      origin: {
        ip: origin.ip,
        userAgent: origin.userAgent?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
      },
    };

    // Store device auth request (keyed by device code hash)
    await redisService.set(
      `${DEVICE_KEY_PREFIX}${deviceCodeHash}`,
      JSON.stringify(authRequest),
      DEVICE_AUTH_TTL_SECONDS
    );

    // The consent URL is served by the backend and redirects to the dashboard
    const verificationUrl = `${baseUrl}/api/sdk/auth/sso/consent`;
    const verificationUrlComplete = `${verificationUrl}?user_code=${encodeURIComponent(userCode)}`;

    logger.info(`[SDK-SSO] Device flow initiated`, {
      userCode,
      deviceCodePrefix: deviceCode.substring(0, 8),
    });

    return {
      deviceCode,
      userCode,
      verificationUrl,
      verificationUrlComplete,
      expiresIn: DEVICE_AUTH_TTL_SECONDS,
      interval: 2, // Poll every 2 seconds
    };
  }

  /**
   * Get a device authorization request by user code.
   * Used by the consent page to display request info.
   */
  async getDeviceAuthByUserCode(rawUserCode: string): Promise<DeviceAuthRequest | null> {
    const userCode = normalizeUserCode(rawUserCode);
    if (!userCode) return null;
    const deviceCodeHash = await redisService.get(`${USER_CODE_KEY_PREFIX}${userCode}`);
    if (!deviceCodeHash) {
      return null;
    }

    const data = await redisService.get(`${DEVICE_KEY_PREFIX}${deviceCodeHash}`);
    if (!data) {
      return null;
    }

    try {
      return JSON.parse(data) as DeviceAuthRequest;
    } catch {
      logger.error(`[SDK-SSO] Failed to parse device auth request for user code: ${userCode}`);
      return null;
    }
  }

  /**
   * Approve (naming who approved it) or deny a pending request.
   * Returns false if the request is missing, expired or already decided.
   */
  async approveOrDeny(rawUserCode: string, approval: SdkSsoApproval | null): Promise<boolean> {
    const userCode = normalizeUserCode(rawUserCode);
    if (!userCode) return false;
    const deviceCodeHash = await redisService.get(`${USER_CODE_KEY_PREFIX}${userCode}`);
    if (!deviceCodeHash) {
      logger.warn(`[SDK-SSO] User code not found for approval: ${userCode}`);
      return false;
    }

    const request = await this.getDeviceAuthByUserCode(userCode);
    if (!request || request.status !== 'pending') {
      logger.warn(`[SDK-SSO] Device auth request missing or already processed: ${userCode}`);
      return false;
    }

    const decided: DeviceAuthRequest = approval
      ? { ...request, status: 'approved', approval }
      : { ...request, status: 'denied' };

    // The pending check above is advisory; this is the one that counts.
    const won = await redisService
      .getClient()
      .eval(DECIDE_LUA, 1, `${DEVICE_KEY_PREFIX}${deviceCodeHash}`, JSON.stringify(decided));
    if (won !== 1) {
      logger.warn(`[SDK-SSO] Device auth request was decided concurrently: ${userCode}`);
      return false;
    }

    logger.info(`[SDK-SSO] Device auth ${approval ? 'approved' : 'denied'}`, {
      userCode,
      userId: approval?.userId,
      workspaceId: approval?.workspaceId,
    });

    return true;
  }

  /**
   * Poll for the authorization result.
   * A decided request is deleted in the same step it is read, so a session is
   * minted once even for concurrent polls.
   */
  async pollForAuthorization(deviceCode: string): Promise<DeviceFlowPollResult> {
    const data = (await redisService
      .getClient()
      .eval(TAKE_LUA, 1, `${DEVICE_KEY_PREFIX}${this.hashDeviceCode(deviceCode)}`)) as string | null;

    if (!data) {
      // Key expired, never existed, or already collected
      return { status: 'expired' };
    }

    let authRequest: DeviceAuthRequest;
    try {
      authRequest = JSON.parse(data) as DeviceAuthRequest;
    } catch {
      logger.error(`[SDK-SSO] Failed to parse device auth request during poll`);
      return { status: 'expired' };
    }

    if (authRequest.status === 'pending') {
      return { status: 'pending' };
    }

    // The device key is gone; the user-code pointer now leads nowhere, so
    // removing it is housekeeping and need not be atomic with the take.
    await redisService.del(`${USER_CODE_KEY_PREFIX}${authRequest.userCode}`);

    if (authRequest.status === 'denied') return { status: 'denied' };
    if (!authRequest.approval) {
      logger.error('[SDK-SSO] Approved request names no approver');
      return { status: 'expired' };
    }
    return { status: 'approved', approval: authRequest.approval, refresh: authRequest.refresh === true };
  }

  /**
   * Start the session for a request `pollForAuthorization` just handed out: an auth session
   * of its own (one row per approved device flow: the device key is unique to this sign-in)
   * and an access token that names it (`sid`), so it can be revoked. A client that asked for
   * a refresh token gets one, and its session lasts as long as a browser login; otherwise the
   * session ends with its access token.
   */
  async startSession(
    approval: SdkSsoApproval,
    origin: DeviceAuthOrigin,
    options: { refresh: boolean },
  ): Promise<SdkSsoSessionStart> {
    // A public route (/poll): no request user, so the lookup runs as system (bypassAcl).
    const user = await getSdkSsoSignedInUserData(approval.userId);
    if (!user?.orgMember) {
      throw new Error(`SDK SSO: user ${approval.userId} has no org membership`);
    }
    if (user.workspaceId !== approval.workspaceId) {
      throw new Error(`SDK SSO: user ${approval.userId} is not in workspace ${approval.workspaceId}`);
    }

    const refreshToken = newRefreshToken();
    const refreshTokenExpiry = new Date();
    if (options.refresh) refreshTokenExpiry.setDate(refreshTokenExpiry.getDate() + config.session.expiryDays);
    else refreshTokenExpiry.setTime(refreshTokenExpiry.getTime() + config.jwt.expirationSeconds * 1000);

    const { sessionId, workspaceAccessId } = await authSessionService.createExternalSession({
      orgMemberId: user.orgMemberId,
      orgId: user.orgMember.orgId,
      deviceKey: `sdk-${crypto.randomUUID()}`,
      platform: 'sdk',
      // Without a refresh grant the token is never handed out, so the session cannot be renewed.
      refreshTokenHash: storedRefreshToken(hashRefreshToken(refreshToken)),
      refreshTokenExpiry,
      deviceInfo: {
        client: 'xyne-sso',
        userAgent: origin.userAgent?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
        ip: origin.ip,
        timestamp: new Date().toISOString(),
      },
      workspaceId: approval.workspaceId,
    });

    void userActivityTrackingService.trackLogin(approval.userId, {
      sessionId,
      method: 'SDK_SSO',
      platform: Platform.WEB,
    });

    const minted = mintAccessToken({ user, sessionId, workspaceAccessId, refreshTokenExpiry });
    return {
      token: minted.token,
      expiresAt: minted.expiresAt,
      ...(options.refresh ? { refresh: { refreshToken, refreshExpiresAt: refreshTokenExpiry.getTime() } } : {}),
    };
  }

  /**
   * Trade a refresh token for a new session JWT and a new refresh token.
   *
   * Rotation, with two guards:
   * - Reuse detection. A spent token presented again, after the grace window,
   *   means two parties hold it, so the session is revoked and both must sign
   *   in again.
   * - A grace window. For `ROTATION_GRACE_SECONDS` after a rotation the old
   *   token answers with the pair it was rotated to, so local processes sharing
   *   one sign-in that refresh at the same moment all land on the same pair.
   *   Two refreshes racing on the same token are settled by a SET NX on the
   *   grace key: one rotates, the other waits for its result. The pair is
   *   sealed under a key derived from the old token, so only a holder of that
   *   token can read it from Redis.
   */
  async refresh(refreshToken: string): Promise<SdkSsoRefreshResult> {
    const hash = hashRefreshToken(refreshToken);
    const rotatedKey = `${ROTATED_KEY_PREFIX}${hash}`;

    const settled = await this.awaitRotation(rotatedKey, refreshToken);
    if (settled) return settled;

    // A public route (/refresh): no request user, so the lookup runs as system (bypassAcl).
    const session = await getSdkSsoSessionByTokenData(storedRefreshToken(hash));

    if (!session) {
      // Checked again: a concurrent rotation may have claimed the token
      // between the first check and the lookup.
      const late = await this.awaitRotation(rotatedKey, refreshToken);
      if (late) return late;

      const spentSessionId = await redisService.get(`${SPENT_KEY_PREFIX}${hash}`);
      if (spentSessionId) {
        logger.warn('[SDK-SSO] Spent refresh token reused; revoking its session', {
          sessionId: spentSessionId,
        });
        await authSessionService.revokeById(spentSessionId, AuthSessionRevokeReason.REFRESH_TOKEN_REUSED);
      }
      return { status: 'invalid' };
    }

    // Session live, member still in the org, and the user row the SDK session
    // was approved for (its workspace) still active.
    if (session.status !== AuthSessionStatus.ACTIVE || session.refreshTokenExpiry <= new Date()) {
      return { status: 'invalid' };
    }
    const access = await getLastWorkspaceAccessForRefreshData(session.id);
    const user = access ? await getSdkSsoRefreshUserData(session.orgMemberId, access.workspaceId) : null;
    if (
      !access ||
      !user ||
      !isEmailDomainAllowed(user.email) ||
      user.status !== UserStatus.ACTIVE ||
      user.leftAt ||
      !user.orgMember ||
      user.orgMember.leftAt
    ) {
      return { status: 'invalid' };
    }

    // Claim the rotation; a concurrent refresh that loses waits for the winner.
    const claimed = await redisService.set(
      rotatedKey,
      JSON.stringify({ pending: true }),
      ROTATION_GRACE_SECONDS,
      true,
    );
    if (!claimed) return (await this.awaitRotation(rotatedKey, refreshToken)) ?? { status: 'busy' };

    const nextRefreshToken = newRefreshToken();
    const rotated = await authSessionService.rotateTokenHash(
      session.id,
      storedRefreshToken(hash),
      storedRefreshToken(hashRefreshToken(nextRefreshToken)),
    );
    if (!rotated) {
      await redisService.del(rotatedKey);
      return { status: 'invalid' };
    }

    const minted = mintAccessToken({
      user,
      sessionId: session.id,
      workspaceAccessId: access.id,
      refreshTokenExpiry: session.refreshTokenExpiry,
    });

    const refreshed: SdkSsoRefreshedSession = {
      userId: user.id,
      workspaceId: user.workspaceId,
      token: minted.token,
      expiresAt: Date.now() + minted.lifetimeSeconds * 1000,
      refreshToken: nextRefreshToken,
      refreshExpiresAt: session.refreshTokenExpiry.getTime(),
    };

    await redisService.set(rotatedKey, JSON.stringify({ sealed: sealRotation(refreshToken, refreshed) }), ROTATION_GRACE_SECONDS);
    const remainingSeconds = Math.ceil((session.refreshTokenExpiry.getTime() - Date.now()) / 1000);
    if (remainingSeconds > 0) {
      await redisService.set(`${SPENT_KEY_PREFIX}${hash}`, session.id, remainingSeconds);
    }

    logger.info('[SDK-SSO] Refresh token rotated', { sessionId: session.id, userId: user.id });
    return { status: 'refreshed', session: refreshed };
  }

  /**
   * The outcome of a rotation of this token that is under way or just happened:
   * the pair it was rotated to, `busy` if it does not finish in time, or null
   * if there is none.
   */
  private async awaitRotation(rotatedKey: string, refreshToken: string): Promise<SdkSsoRefreshResult | null> {
    const deadline = Date.now() + ROTATION_WAIT_MS;
    for (;;) {
      const raw = await redisService.get(rotatedKey);
      if (!raw) return null;
      try {
        const record = JSON.parse(raw) as { pending?: boolean; sealed?: string };
        if (record.sealed) {
          const session = openRotation(refreshToken, record.sealed);
          return session ? { status: 'refreshed', session } : { status: 'invalid' };
        }
      } catch {
        return null;
      }
      if (Date.now() >= deadline) return { status: 'busy' };
      await sleep(ROTATION_POLL_MS);
    }
  }

  /**
   * End the session a refresh token renews. A token that is unknown, spent or
   * already revoked is not an error: signing out is idempotent.
   */
  async revokeRefreshToken(refreshToken: string): Promise<void> {
    const hash = hashRefreshToken(refreshToken);
    // A public route (/logout): no request user, so the lookup runs as system (bypassAcl).
    const session = await getSdkSsoSessionByTokenData(storedRefreshToken(hash));
    const sessionId = session?.id ?? (await redisService.get(`${SPENT_KEY_PREFIX}${hash}`));
    if (!sessionId) return;
    await authSessionService.revokeById(sessionId, AuthSessionRevokeReason.LOGOUT);
    await redisService.del(`${ROTATED_KEY_PREFIX}${hash}`);
  }
}

export const sdkSsoService = new SdkSsoService();
