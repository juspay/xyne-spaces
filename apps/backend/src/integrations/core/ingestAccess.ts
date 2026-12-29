/**
 * The access checks of the providers' webhooks (/api/external-source-sync/:sourceName/ingest),
 * which have no login: the adapter for `:sourceName`, and the request authenticated by that
 * adapter against the source's stored credentials (an HMAC over the JSON body as sent, a JWT, a
 * client state...). Formerly the adapterResolver and authenticate middlewares.
 *
 * The providers' handshakes and skips are answers, not refusals: plain text (a challenge), the
 * adapter's own JSON, or a 200 `{ success: true, skipped: true, ... }`, which a ContractError
 * (always JSON with an `error`) cannot say. So a check returns the answer, and the controller
 * sends it (`sendIngestAnswer`), as `incomingWebhookSecret` does for the Xyne Apps webhooks.
 */

import type { Response } from 'express';
import type { DbExternalSource } from '@/database/db';
import { config } from '@/config/env';
import type { AccessCheck } from '@/framework/api';
import type { ExternalSourceAdapter } from './types';
import { adapterRegistry } from './adapterRegistry';
import { isMetaMessagingPlatform } from '../social-media/constants';
import { logger } from '../../utils/logger';
import { logSourceName } from '../../utils/redact';
import { resolveIngestSourceForPayload, backfillExternalSourceCredentials } from '@/bypassAcl/serviceLayerServices';
import { decrypt, encrypt } from '../../services/encryptionService';

/**
 * An answer the controller sends as it is: JSON (`res.json`), or `res.send` (with `type` as the
 * Content-Type when set; else Express's own, `text/html` for a string).
 */
export type IngestAnswer = { status: number; json: unknown } | { status: number; send: unknown; type?: string };

/** Sends a check's answer, exactly as the middlewares did. */
export function sendIngestAnswer(res: Response, answer: IngestAnswer): void {
  if ('send' in answer) {
    if (answer.type) res.set('Content-Type', answer.type);
    res.status(answer.status).send(answer.send);
    return;
  }
  res.status(answer.status).json(answer.json);
}

/** The adapter for `:sourceName`, or the answer instead (a provider's query handshake, 404 for an unknown provider). */
type AdapterVerdict = { ok: true; adapter: ExternalSourceAdapter } | { ok: false; answer: IngestAnswer };

/** The source the request authenticated as, or the answer instead (a skip, a test payload, a refusal). */
export type IngestAccess =
  | { ok: true; adapter: ExternalSourceAdapter; sourceName: string; source: DbExternalSource }
  | { ok: false; answer: IngestAnswer };

/**
 * The adapter registered for `sourceName`. A provider's verification by query parameter (e.g.
 * Microsoft's `?validationToken`) is answered here, before any source lookup: the source may not
 * exist yet while the subscription is being set up.
 */
function resolveAdapter(sourceName: string, query: Record<string, unknown>): AdapterVerdict {
  try {
    if (!sourceName) {
      return { ok: false, answer: { status: 400, json: { error: 'sourceName is required' } } };
    }
    const adapter = adapterRegistry.getAdapter(sourceName);
    if (adapter.isTestQueryParam) {
      const result = adapter.isTestQueryParam(query as Record<string, string | undefined>);
      if (result.isTest && result.response) {
        return { ok: false, answer: { status: result.response.status, send: result.response.body, type: 'text/plain' } };
      }
    }
    logger.debug(`Resolved ${adapter.name} adapter for ${logSourceName(sourceName)}`);
    return { ok: true, adapter };
  } catch (error) {
    logger.error('Adapter resolution error:', error);
    return {
      ok: false,
      answer: {
        status: 404,
        json: { error: 'Adapter not found', message: error instanceof Error ? error.message : 'Unknown error' },
      },
    };
  }
}

/**
 * GET: a provider checking the address. Plain `OK`, except with `hub.mode` (Meta's subscription
 * handshake), where the adapter answers its challenge (or 404 for an unknown provider). Health
 * probes (Slack, Microsoft, Ozonetel...) keep the plain `OK`.
 */
export function ingestAddressCheck(): AccessCheck<IngestAnswer> {
  return async ({ params, query }) => {
    const providerQuery = (query ?? {}) as Record<string, unknown>;
    if (providerQuery['hub.mode']) {
      const verdict = resolveAdapter((params as { sourceName: string }).sourceName, providerQuery);
      if (!verdict.ok) return verdict.answer;
    }
    return { status: 200, send: 'OK' };
  };
}

/**
 * POST: the adapter for `:sourceName`, then the source the request authenticates as, by that
 * adapter, against the source's decrypted credentials. Its JSON body's exact bytes (the route's
 * `keepRawBody`) are what an HMAC is checked over; a urlencoded body has none, as before.
 */
export function ingestSourceAuth(): AccessCheck<IngestAccess> {
  return async ({ params, query, body, rawBody, headers }) => {
    const sourceName = (params as { sourceName: string }).sourceName;
    const resolved = resolveAdapter(sourceName, (query ?? {}) as Record<string, unknown>);
    if (!resolved.ok) return resolved;
    const { adapter } = resolved;
    // `body` is the parsed body as the provider sent it (each adapter reads its own payload).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const payload = body as any;

    try {
      if (adapter.isTestPayload) {
        const testPayloadResult = adapter.isTestPayload(payload);
        if (testPayloadResult.isTest && testPayloadResult.response) {
          return { ok: false, answer: { status: testPayloadResult.response.status, json: testPayloadResult.response.body } };
        }
      }
      // The EXACT original string the provider sent (before any parsing), for HMAC verification.
      // Empty for a urlencoded body, which no signature covers.
      const rawBodyText = rawBody?.toString('utf8') ?? '';

      // Meta signs with the app's secret, not a source's, so an unsigned or forged request is
      // refused before any lookup: finding the source queries every workspace for each Page named.
      if (isMetaMessagingPlatform(adapter.name)) {
        const signed = await adapter.authenticate(rawBodyText, headers as Record<string, string | string[]>, '', sourceName);
        if (!signed.authenticated) {
          logger.warn(`Authentication failed for source: ${logSourceName(sourceName)}`);
          return { ok: false, answer: { status: 401, json: { error: 'Authentication failed', hint: 'Invalid signature or JWT' } } };
        }
      }

      // Found one workspace at a time, then read once in the workspace that has it.
      const { source, resolvedSourceName } = await resolveIngestSourceForPayload(sourceName, payload);

      if (!source) {
        logger.warn(`Sync request received for unknown source: ${logSourceName(resolvedSourceName)} (route: ${logSourceName(sourceName)})`);
        return {
          ok: false,
          answer: {
            status: 200,
            json: { success: true, skipped: true, reason: 'unknown_source', sourceName: resolvedSourceName },
          },
        };
      }

      if (!source.isActive) {
        logger.warn(`Skipping ingest for disconnected source: ${logSourceName(resolvedSourceName)} (isActive=false)`);
        // Meta retries on non-2xx indefinitely; return 200 for Instagram/Facebook so a disconnected
        // account doesn't trigger a retry storm. Other providers keep the original 504
        // so their own retry semantics are unaffected.
        const isMeta = isMetaMessagingPlatform(source.sourceType);
        return {
          ok: false,
          answer: {
            status: isMeta ? 200 : 504,
            json: { success: isMeta, skipped: true, reason: 'inactive_source', sourceName: resolvedSourceName },
          },
        };
      }

      let decryptedCredentials: string;
      try {
        decryptedCredentials = decrypt(source.credentials);
      } catch (error) {
        logger.error(`Failed to decrypt credentials for source: ${logSourceName(resolvedSourceName)}`, error);
        return {
          ok: false,
          answer: { status: 500, json: { error: 'Server configuration error', hint: 'Failed to decrypt credentials' } },
        };
      }

      const authResult = await adapter.authenticate(
        rawBodyText,
        headers as Record<string, string | string[]>,
        decryptedCredentials,
        resolvedSourceName,
      );

      if (!authResult.authenticated) {
        logger.warn(`Authentication failed for source: ${logSourceName(resolvedSourceName)}`);
        return { ok: false, answer: { status: 401, json: { error: 'Authentication failed', hint: 'Invalid signature or JWT' } } };
      }

      const observedClientState = authResult.metadata?.clientState;
      if (observedClientState && config.microsoftGraph.clientStateBackfillEnabled) {
        try {
          const credentials = JSON.parse(decryptedCredentials) as { clientState?: string; [key: string]: unknown };
          if (!credentials.clientState) {
            credentials.clientState = observedClientState;
            const encryptedCredentials = encrypt(JSON.stringify(credentials));
            await backfillExternalSourceCredentials(source.id, source.workspaceId, encryptedCredentials);
            source.credentials = encryptedCredentials;
            logger.info(`Backfilled Microsoft clientState for source: ${logSourceName(resolvedSourceName)}`);
          }
        } catch (error) {
          logger.warn(`Failed to backfill Microsoft clientState for source: ${logSourceName(resolvedSourceName)}`, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      // Test webhooks, health checks...: acknowledged, not processed.
      if (authResult.skipProcessing) {
        logger.info(`Skipping processing for ${logSourceName(resolvedSourceName)}: ${authResult.reason || 'no reason provided'}`);
        return { ok: false, answer: { status: 200, json: { success: true, skipped: true, reason: authResult.reason } } };
      }

      logger.info(`Authenticated source: ${logSourceName(resolvedSourceName)}`);
      return { ok: true, adapter, sourceName: resolvedSourceName, source };
    } catch (error) {
      logger.error('Authentication error:', error);
      return {
        ok: false,
        answer: {
          status: 500,
          json: { error: 'Authentication failed', message: error instanceof Error ? error.message : 'Unknown error' },
        },
      };
    }
  };
}
