import apn from '@parse/node-apn';
import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';

export type ApnsPayload = {
  title: string;
  message: string;
  type: string;
  notificationId?: string;
  callerName?: string;
  handle?: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  actionUrl?: string;
  metadata?: Record<string, unknown>;
  uuid?: string;
};

const isProduction = config.env === 'production';

export function apnsProxyFromUrl(raw: string): { host: string; port: number } | undefined {
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    logger.warn('APNS proxy ignored: HTTPS_PROXY is not a valid URL');
    return undefined;
  }
  if (url.protocol !== 'http:') {
    logger.warn('APNS proxy ignored: only http:// proxies are supported', { protocol: url.protocol });
    return undefined;
  }
  return { host: url.hostname, port: Number(url.port) || 80 };
}

const APNS_REQUEST_TIMEOUT_MS = 10000;
/** Apple refuses a provider token older than an hour, and one renewed more than once in 20 minutes. */
const PROVIDER_TOKEN_LIFETIME_MS = 50 * 60 * 1000;

/** One push as APNs takes it: its headers' values and its JSON body. */
type ApnsRequest = {
  topic: string;
  pushType: 'voip' | 'alert' | 'background';
  priority: 5 | 10;
  /** Seconds since 1970 after which Apple drops it; unset, Apple keeps trying. */
  expiry?: number;
  body: Record<string, unknown>;
};

class ApnsService {
  /** Direct sends only (no egress gateway): node-apn's own connection to Apple. */
  private provider?: apn.Provider;
  /** The signing key, for sends through the egress gateway. */
  private signing?: { key: string; keyId: string; teamId: string };
  private providerToken?: { value: string; madeAt: number };
  private bundleId?: string;
  private logger = logger.child({ module: 'ApnsService' });

  constructor() {
    if (config.apns.keyId && config.apns.teamId && config.apns.p8Base64 && config.apns.bundleId) {
      try {
        const p8Content = Buffer.from(config.apns.p8Base64, 'base64').toString('utf8');
        const tokenConfig = {
          key: p8Content,
          keyId: config.apns.keyId,
          teamId: config.apns.teamId,
        };

        this.bundleId = config.apns.bundleId;

        // Through the egress gateway when there is one, as FCM's sends: this process opens no
        // connection to Apple (or to the outbound proxy), it only signs the provider token.
        if (isEgressGatewayOn()) {
          this.signing = tokenConfig;
          this.logger.info('APNS services initialized: sends go through the egress gateway');
          return;
        }

        const proxy = apnsProxyFromUrl(config.ssrf.egressProxyUrl);
        this.provider = new apn.Provider({
          token: tokenConfig,
          production: isProduction,
          requestTimeout: APNS_REQUEST_TIMEOUT_MS,
          ...(proxy ? { proxy } : {}),
          // @ts-ignore - needed when network has broken IPv6 then then fall back to IPv4
          family: 4,
        });

        this.logger.info('APNS VoIP and Standard services initialized using split providers', {
          proxy: proxy ? `${proxy.host}:${proxy.port}` : 'none',
        });
      } catch (error) {
        this.logger.error('Failed to initialize APNS service', error);
      }
    } else {
      this.logger.warn('APNS services disabled: Missing configuration');
    }
  }

  isSendEnabled(): boolean {
    return !!this.provider || !!this.signing;
  }

  /** Apple's provider token (ES256, signed with the .p8 key), reused until it is 50 minutes old. */
  private getProviderToken(signing: { key: string; keyId: string; teamId: string }): string {
    const now = Date.now();
    if (!this.providerToken || now - this.providerToken.madeAt > PROVIDER_TOKEN_LIFETIME_MS) {
      const value = jwt.sign({ iss: signing.teamId, iat: Math.floor(now / 1000) }, signing.key, {
        algorithm: 'ES256',
        header: { alg: 'ES256', kid: signing.keyId },
      });
      this.providerToken = { value, madeAt: now };
    }
    return this.providerToken.value;
  }

  /**
   * One push through the egress gateway: the request node-apn would make (same headers, same body),
   * sealed and delivered by the gateway. Only the status is read: Apple's `reason` comes back
   * encrypted. Returns the status, 200 when Apple took the push.
   */
  private async sendThroughGateway(signing: { key: string; keyId: string; teamId: string }, deviceToken: string, request: ApnsRequest): Promise<number> {
    const host = isProduction ? 'api.push.apple.com' : 'api.sandbox.push.apple.com';
    const send = () =>
      sendExternal({
        direct: {
          url: `https://${host}/3/device/${encodeURIComponent(deviceToken)}`,
          method: 'POST',
          headers: {
            Authorization: `bearer ${this.getProviderToken(signing)}`,
            'apns-topic': request.topic,
            'apns-push-type': request.pushType,
            'apns-priority': String(request.priority),
            ...(request.expiry !== undefined ? { 'apns-expiration': String(request.expiry) } : {}),
          },
        },
        body: request.body,
        timeoutMs: APNS_REQUEST_TIMEOUT_MS,
        operation: 'apns-send',
      });
    let delivered = await send();
    // 403: the provider token was refused (expired, or signed before a clock change). Sign a new one, once.
    if (delivered.status === 403) {
      this.providerToken = undefined;
      delivered = await send();
    }
    return delivered.status;
  }

  async sendVoipPush(token: string, payload: ApnsPayload): Promise<boolean> {
    if ((!this.provider && !this.signing) || !this.bundleId) {
      this.logger.warn('APNS voipProvider or bundleId not initialized, skipping VoIP push');
      return false;
    }

    try {
      // Use the call's externalId as the UUID for CallKit
      // This allows the app to join the call using the UUID when user accepts
      const uuid = payload.relatedEntityId || payload.uuid || crypto.randomUUID();

      const apnsPayload = {
        ...payload,
        uuid,
      };
      const topic = `${this.bundleId}.voip`;
      const expiry = Math.floor(Date.now() / 1000) + 3600;

      if (this.signing) {
        const status = await this.sendThroughGateway(this.signing, token, { topic, pushType: 'voip', priority: 10, expiry, body: apnsPayload });
        if (status !== 200) {
          this.logger.warn('APNS VoIP push failed details', { notificationId: payload.notificationId, status });
          return false;
        }
      } else {
        const notification = new apn.Notification();

        notification.topic = topic;
        notification.priority = 10;
        notification.pushType = 'voip';
        notification.expiry = expiry;
        notification.payload = apnsPayload;

        const result = await this.provider!.send(notification, token);

        if (result.failed.length > 0) {
          this.logger.warn('APNS VoIP push failed details', {
            notificationId: payload.notificationId,
            error: result.failed[0].error?.message,
            status: result.failed[0].status,
          });
          return false;
        }
      }

      this.logger.info('APNS VoIP push sent', {
        notificationId: payload.notificationId,
        uuid,
        relatedEntityId: payload.relatedEntityId,
      });

      return true;
    } catch (error) {
      this.logger.error('Error sending APNS VoIP push', {
        notificationId: payload.notificationId,
        error,
      });
      return false;
    }
  }

  async sendStandardPush(token: string, payload: ApnsPayload): Promise<boolean> {
    if ((!this.provider && !this.signing) || !this.bundleId) {
      this.logger.warn('APNS provider or bundleId not initialized, skipping standard push');
      return false;
    }

    try {
      const bundleId = this.bundleId;
      const isAlert = !!(payload.title || payload.message);

      if (this.signing) {
        // The body node-apn builds below: the payload, with `aps` beside it.
        const aps = {
          'content-available': 1,
          ...(isAlert ? { alert: { title: payload.title, body: payload.message }, sound: 'default' } : {}),
        };
        const status = await this.sendThroughGateway(this.signing, token, {
          topic: bundleId,
          pushType: isAlert ? 'alert' : 'background',
          priority: isAlert ? 10 : 5,
          body: { ...payload, aps },
        });
        if (status !== 200) {
          this.logger.warn('Standard APNS push failed', { notificationId: payload.notificationId, status });
          return false;
        }
      } else {
        const notification = new apn.Notification();

        notification.topic = bundleId;
        notification.priority = 5; // Reduced priority for background
        notification.pushType = 'background';
        notification.contentAvailable = true;

        if (isAlert) {
          notification.priority = 10;
          notification.pushType = 'alert';
          notification.alert = {
            title: payload.title,
            body: payload.message,
          };
          notification.sound = 'default';
        }

        notification.payload = {
          ...payload,
        };

        const result = await this.provider!.send(notification, token);

        if (result.failed.length > 0) {
          this.logger.warn('Standard APNS push failed', {
            notificationId: payload.notificationId,
            error: result.failed[0].error?.message,
          });
          return false;
        }
      }

      this.logger.info('Standard APNS push sent', {
        notificationId: payload.notificationId,
      });

      return true;
    } catch (error) {
      this.logger.error('Error sending standard APNS push', {
        notificationId: payload.notificationId,
        error,
      });
      return false;
    }
  }
}

export const apnsService = new ApnsService();
