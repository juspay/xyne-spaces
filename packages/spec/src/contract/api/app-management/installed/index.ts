import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { CommandType } from '../../../enums.js';

const dateish = z.union([z.date(), z.string()]);
const permissionStatus = z.object({ scope: z.string(), status: z.string() });
const ok = z.object({ ok: z.literal(true) });
const installedAppId = z.object({ installedAppId: z.string().min(1).trim() });
const commandTypeQuery = z.object({ commandType: z.nativeEnum(CommandType) });

const installedCommand = z.object({
  id: z.string(),
  installedAppId: z.string(),
  sourceCommandId: z.string(),
  workspaceId: z.string(),
  commandName: z.string(),
  description: z.string(),
  commandType: z.string(),
  commandAccessibility: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
});
/** The app's history-fetch config as stored, secret header values redacted (appFetchConfig.ts owns the schema). */
const fetchConfig = z.object({
  url: z.string(),
  method: z.enum(['GET', 'POST']),
  encoding: z.enum(['JSON', 'FORM', 'RAW']),
  timeoutMs: z.number(),
  pagination: z.enum(['cursor', 'offset']),
  pageSize: z.number(),
  headers: z.record(z.string(), z.string()).optional(),
  secretHeaders: z.array(z.string()).optional(),
  body: z.string().optional(),
  response: z.object({ messagesPath: z.string(), nextCursorPath: z.string(), fields: z.record(z.string(), z.string()) }),
});

/** One message as the test's mapping read it (appFetchConfig.ts MappedExportMessage). */
const mappedExportMessage = z.object({
  externalId: z.string(),
  externalThreadId: z.string().optional(),
  subject: z.string().optional(),
  body: z.string(),
  sender: z.object({ email: z.string(), name: z.string().optional() }),
  recipients: z.array(z.string()).optional(),
  sentAt: z.string(),
  additionalFormFields: z.record(z.string(), z.unknown()).optional(),
  attachments: z
    .array(z.object({ fileName: z.string(), fileUrl: z.string(), mimeType: z.string().optional(), size: z.number().optional() }))
    .optional(),
});
/** A fetch-config test's report: the request sent (no headers: they carry the signature) and what came back. */
const fetchConfigTestResult = z.object({
  ok: z.boolean(),
  stage: z.enum(['transport', 'response', 'contract']).optional(),
  status: z.number().optional(),
  durationMs: z.number().optional(),
  error: z.string().optional(),
  responsePreview: z.string().optional(),
  messageCount: z.number().optional(),
  skippedCount: z.number().optional(),
  invalidRows: z.array(z.string()).optional(),
  hasNextCursor: z.boolean().optional(),
  sampleMessage: mappedExportMessage.nullable().optional(),
  sent: z.object({ url: z.string(), method: z.enum(['GET', 'POST']), body: z.string().nullable() }),
});

// ── Installed apps ──────────────────────────────────────────────────────────

const resourceParams = z.object({ installedAppId: z.string().min(1).trim(), resourceType: z.string().min(1) });
const attachedResponse = z.object({ resourceType: z.string(), items: z.array(z.object({ id: z.string(), name: z.string() })) });

/** `/apps/installed`: an installed app (dashboard). Key order is the mount order. */
export const installed = route('/installed', {
  /** Edit the caller's INSTALL (not the template): the outbound webhook URL. */
  update: {
    method: 'PATCH',
    path: '/:installedAppId',
    params: installedAppId,
    body: z.object({ webhookUrl: z.string().optional() }),
    response: z.object({ webhookUrl: z.string().nullable() }),
  },
  permissions: {
    method: 'GET',
    path: '/:installedAppId/permissions',
    params: installedAppId,
    response: z.object({ permissions: z.array(z.string()), permissionsPending: z.boolean(), statuses: z.array(permissionStatus) }),
  },
  permissionsSet: {
    method: 'POST',
    path: '/:installedAppId/permissions',
    params: installedAppId,
    body: z.object({ permissions: z.array(z.string()) }),
    response: ok,
  },
  permissionsActivate: {
    method: 'POST',
    path: '/:installedAppId/permissions/activate',
    params: installedAppId,
    response: ok,
  },
  commands: {
    method: 'GET',
    path: '/:installedAppId/commands',
    params: installedAppId,
    query: commandTypeQuery,
    response: z.array(installedCommand),
  },
  resources: {
    method: 'GET',
    path: '/:installedAppId/resources/:resourceType',
    params: resourceParams,
    response: attachedResponse,
  },
  /** A delta (added / removed ids), not the whole set; takes effect at once. */
  resourcesSet: {
    method: 'PATCH',
    path: '/:installedAppId/resources/:resourceType',
    params: resourceParams,
    body: z.object({
      added: z.array(z.string().min(1)).optional(),
      removed: z.array(z.string().min(1)).optional(),
    }),
    response: attachedResponse,
  },
  fetchConfig: {
    method: 'GET',
    path: '/:installedAppId/fetch-config',
    params: installedAppId,
    response: z.union([z.object({ configured: z.boolean(), config: fetchConfig.nullable() }), z.object({ configured: z.literal(true), config: z.null(), invalid: z.literal(true), error: z.string() })]),
  },
  fetchConfigDelete: {
    method: 'DELETE',
    path: '/:installedAppId/fetch-config',
    params: installedAppId,
    response: z.object({ configured: z.literal(false) }),
  },
  /**
   * Replace the config. The body is the config itself, checked by the controller against the
   * backend's AppFetchConfigSchema (400 `Invalid fetch configuration` with `issues`); secret header
   * values left redacted keep their stored value.
   */
  fetchConfigSet: {
    method: 'PUT',
    path: '/:installedAppId/fetch-config',
    params: installedAppId,
    // The top-level keys of AppFetchConfigSchema (apps/core/appFetchConfig.ts), each checked there.
    body: z.object({
      url: z.unknown().optional(),
      method: z.unknown().optional(),
      headers: z.unknown().optional(),
      secretHeaders: z.unknown().optional(),
      encoding: z.unknown().optional(),
      body: z.unknown().optional(),
      timeoutMs: z.unknown().optional(),
      pagination: z.unknown().optional(),
      pageSize: z.unknown().optional(),
      response: z.unknown().optional(),
    }),
    response: z.object({ configured: z.literal(true), config: fetchConfig }),
  },
  /**
   * One real signed request over the last 24 hours, nothing ingested. `config` (unsaved form state,
   * checked like a save) else the stored one; `channelId` renders {{channel.*}} for real. Both are
   * checked by the controller, after the install lookup, as before. A failed test is a 200 with
   * `ok: false` and the `stage` it broke at.
   */
  fetchConfigTest: {
    method: 'POST',
    path: '/:installedAppId/fetch-config/test',
    params: installedAppId,
    body: z.object({ config: z.unknown().optional(), channelId: z.unknown().optional() }),
    response: fetchConfigTestResult,
  },
});
