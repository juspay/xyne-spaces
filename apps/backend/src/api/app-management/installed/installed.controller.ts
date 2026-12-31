import { xyneApps } from '@/api/app-management/xyne-apps.access';
import { AccessType, AppPermissionStatus } from '@xyne/shared';
import { api } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import { CommandType } from '@/database/repositories/appCommandRepository';
import { ContractError, controller } from '@/framework/api';
import { appResourceAccessService } from '@/services/appResourceAccessService';
import type { AuthenticatedUser } from '@/types/express';
import { isValidUrl } from '@/utils/urlUtils';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { decrypt } from '@/services/encryptionService';
import { z } from 'zod';
import { isInstallWebhookHostAllowed, isInternalMappedHost } from '../../../apps/core/appUrlResolver';
import {
  AppFetchConfigSchema,
  buildDefaultFetchConfig,
  buildSignedFetchRequest,
  mapExportPage,
  parseFetchConfig,
  preserveRedactedSecrets,
  redactFetchConfig,
  serializeFetchConfig,
  type AppFetchVariables,
} from '../../../apps/core/appFetchConfig';
import { dispatchAppFetch, readCappedText } from '../../../apps/core/appFetchDispatch';
import { attachableResourceFor, type AttachableResource } from '../../../apps/core/attachableResources';
import { appCommandRepository, internal, permissionsFailure, refuseSystemApp } from '../dashboard.helpers';

// ─── Installed apps ─────────────────────────────────────────────────────────

/** The install, if it belongs to the caller's workspace (via its bot user): another workspace's is "not found". */
function findOwnInstall(installedAppId: string, workspaceId: string) {
  return repositories.installedApps.findFirst({ where: { id: installedAppId, user: { workspaceId } } });
}

function requireWorkspaceId(user: AuthenticatedUser | undefined, message: string): string {
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(400, { error: message });
  return workspaceId;
}

/** PATCH /app-management/installed/:installedAppId: the outbound webhook URL of the caller's install. */
export const updateInstalledApp = controller(api.appManagement.installed.update, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
    const { webhookUrl } = input.body;
    if (webhookUrl !== undefined && webhookUrl !== '' && !isValidUrl(webhookUrl)) {
      throw new ContractError(400, { error: 'Invalid webhook URL format', code: 'INVALID_WEBHOOK_URL' });
    }
    const install = await findOwnInstall(input.params.installedAppId, workspaceId);
    if (!install) {
      throw new ContractError(404, { error: 'Installed app not found in this workspace', code: 'INSTALLED_APP_NOT_FOUND' });
    }
    await refuseSystemApp(install.appId);
    if (webhookUrl && !(await isInstallWebhookHostAllowed(webhookUrl.trim(), install.appId))) {
      throw new ContractError(400, { error: 'This webhook host is reserved for the app it belongs to', code: 'RESERVED_WEBHOOK_HOST' });
    }
    const updated = await repositories.installedApps.update(install.id, {
      webhookUrl: webhookUrl === undefined ? install.webhookUrl : webhookUrl.trim() || null,
    });
    return { webhookUrl: updated.webhookUrl };
  } catch (error) {
    throw internal(error, 'Error updating installed app:');
  }
});

/** GET /app-management/installed/:installedAppId/permissions: the INSTALL's permissions with approval statuses. */
export const getInstalledPermissions = controller(api.appManagement.installed.permissions, { checks: xyneApps(AccessType.READ) }, async (input) => {
  try {
    const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
    const install = await findOwnInstall(input.params.installedAppId, workspaceId);
    if (!install) throw new ContractError(404, { error: 'Installed app not found in this workspace' });

    const permissions = await repositories.appPermissions.getInstalledPermissions(install.id);
    const permissionsPending = await repositories.appPermissions.hasPermissionsPendingReinstall(install.id);
    const statuses = await repositories.appPermissions.getInstalledPermissionsWithStatus(install.id);
    const hasApproved = statuses.some((p) => p.status === AppPermissionStatus.APPROVED);
    if (statuses.length > 0 && !hasApproved) {
      throw new ContractError(403, {
        error: 'no_approved_permissions',
        message: 'All permissions are pending activation. Please update the app.',
        permissions,
        permissionsPending,
        statuses,
      });
    }
    if (permissions.length === 0) {
      throw new ContractError(403, {
        error: 'no_permissions',
        message: 'No permissions have been granted to this app.',
        permissions,
        permissionsPending,
        statuses,
      });
    }
    return { permissions, permissionsPending, statuses };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /app-management/installed/:installedAppId/permissions: replace the INSTALL's permissions (no version bump). */
export const setInstalledPermissions = controller(api.appManagement.installed.permissionsSet, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
    const install = await findOwnInstall(input.params.installedAppId, workspaceId);
    if (!install) throw new ContractError(404, { error: 'Installed app not found in this workspace' });
    await refuseSystemApp(install.appId);
    await repositories.appPermissions.setInstalledPermissions(install.id, input.body.permissions);
    return { ok: true as const };
  } catch (error) {
    throw permissionsFailure(error);
  }
});

/** POST /app-management/installed/:installedAppId/permissions/activate: pending edits to approved, deletions applied. */
export const activateInstalledPermissions = controller(api.appManagement.installed.permissionsActivate, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
    const install = await findOwnInstall(input.params.installedAppId, workspaceId);
    if (!install) throw new ContractError(404, { error: 'Installed app not found in this workspace' });
    await refuseSystemApp(install.appId);
    await repositories.appPermissions.activateInstalledPermissions(install.id);
    return { ok: true as const };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError(500, { error: error instanceof Error ? error.message : 'Internal server error' });
  }
});

/** GET /app-management/installed/:installedAppId/commands?commandType=: the INSTALL's snapshot, scoped to the caller's workspace. */
export const listInstalledCommands = controller(api.appManagement.installed.commands, { checks: xyneApps(AccessType.READ) }, async (input) => {
  try {
    const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
    const install = await findOwnInstall(input.params.installedAppId, workspaceId);
    if (!install) throw new ContractError(404, { error: 'Installed app not found in this workspace' });
    return await appCommandRepository.findInstalledByInstalledAppId(input.params.installedAppId, input.query.commandType as CommandType);
  } catch (error) {
    throw internal(error, '[COMMANDS] getInstalledCommands error:');
  }
});

// ─── Attached resources ─────────────────────────────────────────────────────

/** The install (in the caller's workspace: another workspace's is a 404, not a 403) and the resource type. */
async function resolveAttachable(params: { installedAppId: string; resourceType: string }, user: AuthenticatedUser | undefined) {
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(400, { error: 'installedAppId, resourceType and workspace are required' });
  const resource = attachableResourceFor(params.resourceType);
  if (!resource) throw new ContractError(404, { error: `Unknown resource type "${params.resourceType}"` });
  const install = await findOwnInstall(params.installedAppId, workspaceId);
  if (!install) throw new ContractError(404, { error: 'Installed app not found in this workspace' });
  return { install, resource, workspaceId };
}

/** `describe` also filters, so a grant whose target was deleted drops out of the UI. */
async function currentAttachedItems(installedAppId: string, workspaceId: string, resource: AttachableResource) {
  const ids = await appResourceAccessService.listAttachedIds({ workspaceId, installedAppId, entityType: resource.entityType });
  return ids.length ? resource.describe(ids, workspaceId) : [];
}

/** GET /app-management/installed/:installedAppId/resources/:resourceType */
export const listAttachedResources = controller(api.appManagement.installed.resources, { checks: xyneApps(AccessType.READ) }, async (input) => {
  try {
    const { install, resource, workspaceId } = await resolveAttachable(input.params, input.user);
    return { resourceType: resource.kind, items: await currentAttachedItems(install.id, workspaceId, resource) };
  } catch (error) {
    throw internal(error, 'Error listing attached resources:', { error: 'Failed to list attached resources' });
  }
});

/**
 * PATCH /app-management/installed/:installedAppId/resources/:resourceType: a delta (added / removed ids)
 * rather than the whole set, effective at once. An id in both ends up attached (the repository
 * deletes before it creates).
 */
export const setAttachedResources = controller(api.appManagement.installed.resourcesSet, { checks: xyneApps(AccessType.ADMIN) }, async (input) => {
  try {
    const added = [...new Set(input.body.added ?? [])];
    const removed = [...new Set(input.body.removed ?? [])];
    const { install, resource, workspaceId } = await resolveAttachable(input.params, input.user);
    await refuseSystemApp(install.appId);
    // Additions only: removing something already deleted is how an orphan gets pruned.
    if (added.length) {
      const found = await resource.describe(added, workspaceId);
      const missing = added.filter((id) => !found.some((row) => row.id === id));
      if (missing.length) throw new ContractError(400, { error: `Unknown ${resource.kind}`, entityIds: missing });
    }
    await appResourceAccessService.applyAttachmentChanges({
      workspaceId,
      installedAppId: install.id,
      entityType: resource.entityType,
      added,
      removed,
    });
    const items = await currentAttachedItems(install.id, workspaceId, resource);
    logger.info(`[APP-RESOURCES] install ${install.id} ${resource.kind}: +${added.length} -${removed.length} by ${input.user?.id}`);
    return { resourceType: resource.kind, items };
  } catch (error) {
    throw internal(error, 'Error updating attached resources:', { error: 'Failed to update attached resources' });
  }
});

// ─── Fetch config ───────────────────────────────────────────────────────────

const installNotFound = () =>
  new ContractError(404, { error: 'Installed app not found in this workspace', code: 'INSTALLED_APP_NOT_FOUND' });

/**
 * GET /app-management/installed/:installedAppId/fetch-config: the stored config (secrets redacted), or a
 * default derived from the install's webhook URL when none is stored; `configured` tells which.
 */
export const getFetchConfig = controller(api.appManagement.installed.fetchConfig, { checks: xyneApps(AccessType.READ) }, async (input) => {
  try {
    const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
    const install = await findOwnInstall(input.params.installedAppId, workspaceId);
    if (!install) throw installNotFound();

    if (install.fetchConfig) {
      // Parsed rather than passed through raw: a config stored before a schema change should
      // surface as an error here, where someone can fix it, not at fetch time in a worker.
      try {
        return { configured: true, config: redactFetchConfig(parseFetchConfig(install.fetchConfig, 'This install')) };
      } catch (error) {
        return { configured: true, config: null, invalid: true, error: error instanceof Error ? error.message : String(error) };
      }
    }
    const suggested = install.webhookUrl?.trim()
      ? (() => {
          try {
            return buildDefaultFetchConfig(install.webhookUrl!.trim());
          } catch {
            return null;
          }
        })()
      : null;
    return { configured: false, config: suggested };
  } catch (error) {
    throw internal(error, 'Error reading app fetch config:');
  }
});

/** DELETE /app-management/installed/:installedAppId/fetch-config: turns history pulls off for this install. */
export const deleteFetchConfig = controller(api.appManagement.installed.fetchConfigDelete, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
    const install = await findOwnInstall(input.params.installedAppId, workspaceId);
    if (!install) throw installNotFound();
    await refuseSystemApp(install.appId);
    await repositories.installedApps.update(install.id, { fetchConfig: null });
    return { configured: false as const };
  } catch (error) {
    throw internal(error, 'Error clearing app fetch config:');
  }
});

/** A config that broke AppFetchConfigSchema: 400 with each issue's path and message. */
const invalidFetchConfig = (issues: ReadonlyArray<{ path: PropertyKey[] | string; message: string }>) =>
  new ContractError(400, {
    error: 'Invalid fetch configuration',
    code: 'VALIDATION_ERROR',
    issues: issues.map((i) => ({ path: Array.isArray(i.path) ? i.path.join('.') : i.path, message: i.message })),
  });

/**
 * The internally mapped host in a fetch URL, if any. A templated URL that will
 * not parse yet is allowed through here — dispatchAppFetch re-checks the URL
 * once its variables are resolved.
 */
function internalHostInUrl(url: string, ownWebhookUrl: string | null): string | null {
  const hostOf = (value: string | null): string => {
    try {
      return value ? new URL(value).hostname.toLowerCase() : '';
    } catch {
      return '';
    }
  };
  const host = hostOf(url);
  if (!host || !isInternalMappedHost(host)) return null;
  return host === hostOf(ownWebhookUrl) ? null : host;
}

/**
 * PUT /app-management/installed/:installedAppId/fetch-config: the body is the config itself,
 * validated by the shared schema. Secret header values arrive redacted unless the admin retyped
 * them (preserveRedactedSecrets).
 */
export const putFetchConfig = controller(api.appManagement.installed.fetchConfigSet, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
    const parsed = AppFetchConfigSchema.safeParse(input.body);
    if (!parsed.success) throw invalidFetchConfig(parsed.error.issues);

    const install = await findOwnInstall(input.params.installedAppId, workspaceId);
    if (!install) throw installNotFound();
    await refuseSystemApp(install.appId);

    // Rejected on save as well as at dispatch, so the admin is told now rather
    // than by a failed run later. dispatchAppFetch stays the real enforcement:
    // the host map can change after a config is stored. The install's own
    // webhook host is allowed through — that is how a first-party app running
    // in-cluster is reached.
    const forbiddenHost = internalHostInUrl(parsed.data.url, install.webhookUrl);
    if (forbiddenHost) {
      throw invalidFetchConfig([
        {
          path: 'url',
          message:
            `"${forbiddenHost}" is an internal service host and is not this app's own webhook host. ` +
            'A history fetch may only reach the app it belongs to.',
        },
      ]);
    }

    const toStore = preserveRedactedSecrets(parsed.data, install.fetchConfig);
    await repositories.installedApps.update(install.id, { fetchConfig: serializeFetchConfig(toStore) });
    return { configured: true as const, config: redactFetchConfig(toStore) };
  } catch (error) {
    throw internal(error, 'Error saving app fetch config:');
  }
});

const externalSourceRepo = new ExternalSourceRepository();

/** Window the test fetch asks for — recent and tiny, so it is cheap for the app. */
const TEST_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Enough of a failing response to diagnose it, not enough to flood a log line. */
const TEST_BODY_PREVIEW_LIMIT = 2_000;

const TestFetchBodySchema = z.object({
  /** Optional: test as a specific desk channel, so {{channel.*}} render for real. */
  channelId: z.string().trim().min(1).optional(),
});

/**
 * Variables for a test request. With a channel, the real ids render so the app
 * sees exactly what a real pull sends. Without one, placeholders keep the
 * request well-formed while making it obvious in the app's logs that this was
 * a connectivity test and not a real export.
 */
async function buildTestVariables(params: {
  installedAppId: string;
  appId: string;
  workspaceId: string;
  channelId?: string;
  pageSize: number;
}): Promise<AppFetchVariables> {
  const { installedAppId, appId, workspaceId, channelId, pageSize } = params;
  const now = Date.now();

  let resolvedChannel = { id: 'test-channel', name: 'Configuration test' };
  let sourceId = 'test-source';
  if (channelId) {
    const [channel, source] = await Promise.all([
      db.channel.findUnique({ where: { id: channelId }, select: { id: true, name: true, workspaceId: true } }),
      externalSourceRepo.findChannelAppSource(channelId, installedAppId),
    ]);
    // Scoped to the caller's workspace so a channel id from elsewhere cannot be
    // probed through this endpoint.
    if (channel && channel.workspaceId === workspaceId) {
      resolvedChannel = { id: channel.id, name: channel.name };
      if (source) sourceId = source.id;
    }
  }

  return {
    fetch: {
      startDate: new Date(now - TEST_WINDOW_MS).toISOString(),
      endDate: new Date(now).toISOString(),
      // First page in either mode: no cursor, offset zero.
      cursor: '',
      offset: 0,
      limit: pageSize,
    },
    channel: resolvedChannel,
    source: { id: sourceId },
    installedApp: { id: installedAppId },
    app: { id: appId },
    workspace: { id: workspaceId },
  };
}

/**
 * POST /app-management/installed/:installedAppId/fetch-config/test
 *
 * One real, signed request over a recent 24-hour window, with nothing
 * ingested. Exists because the alternative is configuring blind and
 * discovering the mistake in a worker log hours later: it reports the rendered
 * request, the status, and whether the response satisfies the export contract.
 *
 * Tests the config in the request body when one is supplied — so the form can
 * verify before saving — and the stored config otherwise. It makes a real
 * outbound call on the caller's behalf, so it is WRITE rather than READ.
 */
export const testFetchConfig = controller(
  api.appManagement.installed.fetchConfigTest,
  { checks: xyneApps(AccessType.WRITE), rateLimit: webhookLimiter },
  async (input) => {
    try {
      const workspaceId = requireWorkspaceId(input.user, 'installedAppId and workspace are required');
      const install = await findOwnInstall(input.params.installedAppId, workspaceId);
      if (!install) throw installNotFound();

      const { config: bodyConfig, ...rest } = input.body;
      const optionsResult = TestFetchBodySchema.safeParse(rest);
      if (!optionsResult.success) throw new ContractError(400, { error: 'Invalid test options', code: 'VALIDATION_ERROR' });

      let config;
      if (bodyConfig !== undefined) {
        const parsed = AppFetchConfigSchema.safeParse(bodyConfig);
        if (!parsed.success) throw invalidFetchConfig(parsed.error.issues);
        // Secrets arrive masked unless retyped, exactly as on save — otherwise a
        // test of unsaved form state would send the placeholder as the credential.
        config = preserveRedactedSecrets(parsed.data, install.fetchConfig);
      } else {
        try {
          config = parseFetchConfig(install.fetchConfig, 'This install');
        } catch (error) {
          throw new ContractError(400, { error: error instanceof Error ? error.message : String(error), code: 'FETCH_CONFIG_MISSING' });
        }
      }

      const app = await db.apps.findUnique({ where: { id: install.appId }, select: { signingSecret: true } });
      if (!app?.signingSecret) {
        throw new ContractError(400, {
          error: 'App has no signing secret — cannot authenticate the export request',
          code: 'SIGNING_SECRET_MISSING',
        });
      }

      const vars = await buildTestVariables({
        installedAppId: install.id,
        appId: install.appId,
        workspaceId,
        channelId: optionsResult.data.channelId,
        pageSize: config.pageSize,
      });

      const request = buildSignedFetchRequest({ config, vars, signingSecret: decrypt(app.signingSecret) });
      // Echoed so the operator can see exactly what the app will receive —
      // headers are omitted, they carry the signature.
      const sent = {
        url: request.url,
        method: config.method,
        body: typeof request.init.body === 'string' ? request.init.body : null,
      };

      let response: Response;
      const startedAt = Date.now();
      try {
        response = await dispatchAppFetch(request, config.timeoutMs, { ownWebhookUrl: install.webhookUrl });
      } catch (error) {
        return { ok: false, stage: 'transport' as const, error: error instanceof Error ? error.message : String(error), sent };
      }
      const durationMs = Date.now() - startedAt;

      let text: string;
      try {
        text = await readCappedText(response);
      } catch (error) {
        return {
          ok: false,
          stage: 'response' as const,
          status: response.status,
          durationMs,
          error: error instanceof Error ? error.message : String(error),
          sent,
        };
      }
      const preview = text.slice(0, TEST_BODY_PREVIEW_LIMIT);
      if (!response.ok) {
        return {
          ok: false,
          stage: 'response' as const,
          status: response.status,
          durationMs,
          error: `App returned ${response.status}`,
          responsePreview: preview,
          sent,
        };
      }

      // A 200 that does not satisfy the export contract is still a failed test —
      // it would fail identically, and less visibly, inside the worker.
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(text);
      } catch {
        return {
          ok: false,
          stage: 'contract' as const,
          status: response.status,
          durationMs,
          error: 'Response was not valid JSON',
          responsePreview: preview,
          sent,
        };
      }

      // Validated through the configured mapping, not against a fixed shape —
      // so the test proves the mapping the worker will actually use, and a bad
      // path is reported here with the path named rather than at fetch time.
      let page: ReturnType<typeof mapExportPage>;
      try {
        page = mapExportPage(parsedBody, config.response, config.pagination);
      } catch (error) {
        return {
          ok: false,
          stage: 'contract' as const,
          status: response.status,
          durationMs,
          error: error instanceof Error ? error.message : String(error),
          responsePreview: preview,
          sent,
        };
      }

      // Rows the mapping could not read are skipped by mapExportPage rather than
      // thrown, so they must be reported here or a mapping that silently drops
      // most of a page tests green — the exact failure this button exists to catch.
      const skippedCount = page.invalidRows.length;
      const mostlySkipped = skippedCount > 0 && skippedCount >= page.messages.length;
      return {
        ok: !mostlySkipped,
        ...(mostlySkipped && {
          stage: 'contract' as const,
          error: `${skippedCount} of ${skippedCount + page.messages.length} rows could not be mapped`,
        }),
        status: response.status,
        durationMs,
        messageCount: page.messages.length,
        skippedCount,
        invalidRows: page.invalidRows.slice(0, 10),
        hasNextCursor: Boolean(page.nextCursor),
        // The mapped message, so an operator sees what Xyne derived rather than
        // what the app sent — that is where a wrong mapping shows up.
        sampleMessage: page.messages[0] ?? null,
        sent,
      };
    } catch (error) {
      throw internal(error, 'Error testing app fetch config:');
    }
  },
);
