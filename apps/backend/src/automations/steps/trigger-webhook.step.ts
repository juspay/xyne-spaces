import { z } from 'zod';
import { isIP } from 'node:net';
import { BaseActionStep } from './base-step';
import { StepCategory } from '../types/categories';
import { variableRef } from '../engine/variable-ref';
import { OutputSchemaSchema } from '../engine/declared-schema';
import { isSensitiveHeader } from '../engine/webhook-step-encryption';
import { buildWebhookHeaders, toWebhookFormBody } from '../engine/webhook-request';
import { safeWebhookFetch } from '@/utils/ssrfGuard';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { UnreadableString } from '@xyne/spec';
import { stripDlpTokens } from '@xyne/transform/utils/dlpTokens';
import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import type { AutomationContext } from '../types/context';

const HttpMethod = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

const TriggerWebhookConfigSchema = z.object({
  url: variableRef(
    z
      .string()
      .url()
      .refine(s => s.startsWith('https://'), { message: 'URL must use HTTPS.' })
      .refine(
        s => {
          try {
            return isIP(new URL(s).hostname) === 0;
          } catch {
            return false;
          }
        },
        { message: 'URL must use a domain name, not an IP address.' },
      ),
  ).describe('Destination URL (HTTPS, domain name).'),
  method: HttpMethod.default('POST').describe('HTTP method.'),
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe('Custom request headers as key → value pairs. Values support placeholders.'),
  secretHeaders: z
    .array(z.string())
    .optional()
    .describe(
      'Header names whose values are secrets — stored encrypted and redacted in the UI. Common auth headers are sensitive by default.',
    ),
  encoding: z.enum(['JSON', 'FORM', 'RAW']).default('JSON').describe('Request body encoding.'),
  body: variableRef(z.string())
    .optional()
    .describe('Request body. Placeholders like {{trigger.ticket.subject}} are resolved.'),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(10 * 60 * 1000)
    .default(10_000)
    .describe('Request timeout in milliseconds. Max 600000 (10 minutes).'),
  responseSchema: OutputSchemaSchema.default({}).describe(
    'Expected JSON shape of the response body. Declared keys surface as nested variables under responseJson for downstream steps. Leaves are "string" | "number" | "boolean" | "object" | "array".',
  ),
});

const TriggerWebhookOutputSchema = z.object({
  status: z.number(),
  ok: z.boolean(),
  responseBody: z.string(),
  responseJson: z.unknown().nullable(),
});

interface TriggerWebhookOutput extends Record<string, unknown> {
  status: number;
  ok: boolean;
  responseBody: string;
  responseJson: unknown;
}

const RESPONSE_LOG_LIMIT = 4 * 1024;

function urlForLog(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}${u.search ? '?[REDACTED]' : ''}`;
  } catch {
    return '[invalid url]';
  }
}

function safeDecodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname).toLowerCase();
  } catch {
    return pathname.toLowerCase();
  }
}

function ownHosts(): Set<string> {
  const hosts = new Set<string>();
  for (const raw of [config.backendUrl, config.frontendUrl]) {
    try {
      if (raw) hosts.add(new URL(raw).hostname.toLowerCase());
    } catch {
      // unset or malformed: nothing to add
    }
  }
  return hosts;
}

/**
 * A webhook whose body is an UnreadableString (it uses the trigger email's text): sent through
 * the egress gateway, which opens the body and checks the address (`rawBody` request). Its answer
 * comes back encrypted for the backend, so only the status is read: `responseBody` is empty and
 * `responseJson` null. Without the gateway it is refused (the direct path's SSRF guard cannot
 * send a value the backend cannot read).
 */
async function sendUnreadableBody(request: {
  url: string;
  method: string;
  headers: Record<string, string> | undefined;
  encoding: 'JSON' | 'FORM' | 'RAW';
  body: UnreadableString;
  timeoutMs: number;
  logUrl: string;
  workspaceId: string;
}): Promise<TriggerWebhookOutput> {
  const { method, logUrl } = request;
  if (request.encoding === 'FORM') {
    throw new Error('[TRIGGER_WEBHOOK] a form body cannot carry an email\'s text; use JSON or RAW encoding');
  }
  if (!isEgressGatewayOn()) {
    throw new Error('[TRIGGER_WEBHOOK] a body with an email\'s text is sent only through the egress gateway, which is off');
  }
  const response = await sendExternal({
    operation: 'automation:trigger-webhook',
    direct: {
      url: request.url,
      method,
      headers: buildWebhookHeaders(request.headers, request.encoding, { decryptStored: false }),
    },
    body: request.body,
    rawBody: true,
    workspaceId: request.workspaceId,
    timeoutMs: request.timeoutMs,
  });
  const ok = response.status >= 200 && response.status < 300;
  logger.info(`[automations] TRIGGER_WEBHOOK ${method} ${logUrl} → ${response.status} (through the egress gateway)`);
  if (!ok) throw new Error(`[TRIGGER_WEBHOOK] ${method} ${logUrl} returned ${response.status}`);
  return { status: response.status, ok, responseBody: '', responseJson: null };
}

export class TriggerWebhookStep extends BaseActionStep<
  typeof TriggerWebhookConfigSchema,
  TriggerWebhookOutput
> {
  readonly type = 'TRIGGER_WEBHOOK';
  override readonly unreadableTextFields = ['body'] as const;
  readonly configSchema = TriggerWebhookConfigSchema;
  readonly outputSchema = TriggerWebhookOutputSchema;
  readonly name = 'Trigger webhook';
  readonly description =
    'Sends an HTTP request to an external URL — notify another tool, push to an internal API, or hand off to a custom service.';
  readonly category = StepCategory.MESSAGING;
  readonly icon = 'Webhook';

  async execute(
    cfg: z.infer<typeof TriggerWebhookConfigSchema>,
    context: AutomationContext,
  ): Promise<TriggerWebhookOutput> {
    const { url, method, headers, encoding, timeoutMs } = cfg;
    // An UnreadableString when the template uses the trigger email's text (unreadableTextFields).
    const body = cfg.body as string | UnreadableString | undefined;
    const target = new URL(url);
    if (target.protocol !== 'https:' || isIP(target.hostname) !== 0) {
      throw new Error('[TRIGGER_WEBHOOK] URL must be https with a domain name');
    }
    if (ownHosts().has(target.hostname.toLowerCase())) {
      throw new Error('[TRIGGER_WEBHOOK] the URL points at this app itself, which is not allowed');
    }
    // Inbound webhooks start a fresh run chain, so a step calling one (on any hostname that
    // reaches this backend) would sidestep MAX_AUTOMATION_CHAIN.
    if (safeDecodePath(target.pathname).includes('/automation-webhooks/')) {
      throw new Error('[TRIGGER_WEBHOOK] calling an automation webhook URL is not allowed');
    }
    const logUrl = urlForLog(url);

    if (body instanceof UnreadableString && method !== 'GET') {
      return sendUnreadableBody({ url, method, headers, encoding, body, timeoutMs, logUrl, workspaceId: context.automation.workspaceId });
    }

    const init: RequestInit = {
      method,
      headers: buildWebhookHeaders(headers, encoding, { decryptStored: false }),
      redirect: 'manual',
    };

    if (method !== 'GET' && body !== undefined) {
      // The body leaves the system as text: DLP tokens in it go out as placeholders.
      const outgoing = stripDlpTokens(body as string);
      init.body = encoding === 'FORM' ? toWebhookFormBody(outgoing) : outgoing;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    init.signal = controller.signal;

    let status = 0;
    let ok = false;
    let responseBody = '';

    try {
      // Validates the destination and pins the connection to the checked address
      // (rejects internal/private/link-local; rebinding-safe). redirect:'manual' above.
      const res = await safeWebhookFetch(url, init);
      status = res.status;
      ok = res.ok;

      if (status >= 300 && status < 400) {
        throw new Error(
          `[TRIGGER_WEBHOOK] ${method} ${logUrl} returned ${status} (redirect) — redirects are disabled for SSRF safety.`,
        );
      }

      const text = await res.text();
      responseBody = text.length > RESPONSE_LOG_LIMIT
        ? `${text.slice(0, RESPONSE_LOG_LIMIT)}…[truncated ${text.length - RESPONSE_LOG_LIMIT} bytes]`
        : text;

      logger.info(
        `[automations] TRIGGER_WEBHOOK ${method} ${logUrl} → ${status} (${responseBody.length}B)`,
      );

      if (!ok) {
        throw new Error(
          `[TRIGGER_WEBHOOK] ${method} ${logUrl} returned ${status}: ${responseBody.slice(0, 200)}`,
        );
      }

      let responseJson: unknown = null;
      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('json') || responseBody.trimStart().startsWith('{') || responseBody.trimStart().startsWith('[')) {
        try {
          responseJson = JSON.parse(responseBody);
        } catch {
          responseJson = null;
        }
      }

      return { status, ok, responseBody, responseJson };
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        throw new Error(`[TRIGGER_WEBHOOK] ${method} ${logUrl} timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  redactInput(input: Record<string, unknown>): Record<string, unknown> {
    const withUrl = typeof input['url'] === 'string' ? { ...input, url: urlForLog(input['url']) } : input;
    const headers = input['headers'];
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
      return withUrl;
    }
    const marked = input['secretHeaders'] as string[] | undefined;
    const redacted: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
      redacted[k] = isSensitiveHeader(k, marked) ? '[REDACTED]' : String(v);
    }
    return { ...withUrl, headers: redacted };
  }
}

export const triggerWebhookStep = new TriggerWebhookStep();
