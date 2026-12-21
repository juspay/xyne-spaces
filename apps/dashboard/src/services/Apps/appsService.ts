import { apiInstance } from '../clients/apiClient';
import { AppIncomingWebhookAction, CommandType, CommandAccessibility } from '@xyne/shared';

export interface CreateAppRequest {
  name: string;
  description?: string;
  webhookUrl?: string;
}

export interface App {
  id: string;
  name: string;
  description: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/** An app as the listings return it (never its signing secret). Times are epoch ms. */
export interface AppListItem {
  id: string;
  name: string;
  description: string | null;
  createdBy: string;
  workspaceId: string;
  orgId: string;
  scope: string;
  version: number;
  webhookUrl: string | null;
  createdAt: number;
  updatedAt: number;
}

/** What the apps table needs of one install; a search hit carries only part of it. */
export interface InstalledAppSummary {
  id: string;
  appId: string;
  userId: string;
  webhookUrl?: string | null | undefined;
  version?: number | null | undefined;
  createdAt: number;
  updatedAt: number;
}

/** One of the caller's workspace installs, with its app. */
export interface InstalledAppListItem extends InstalledAppSummary {
  workspaceId: string;
  app: AppListItem | null;
}

/** A page starts after this (createdAt, id): the last row of the previous page. */
export interface AppsPageCursor {
  createdAt: number;
  id: string;
}

export interface InstallAppResponse {
  jwtToken: string;
}

export interface UpdateAppRequest {
  name?: string;
  description?: string;
  webhookUrl?: string;
}

export type AppFetchMethod = 'GET' | 'POST';

/**
 * How Xyne calls this app's history export API.
 *
 * Deliberately the same shape as an automation's TRIGGER_WEBHOOK step config —
 * that is what lets the Apps screen reuse WebhookStepForm verbatim. Mirrors the
 * backend's AppFetchConfigSchema; keep the two in step.
 *
 * `body` is a template string: `{{...}}` references are resolved at send time,
 * and an unresolved one renders empty — so `{{fetch.cursor}}` is `""` on the
 * first page. Not sent for GET, where params belong in the URL instead.
 *
 * Secret header values arrive redacted and are preserved on save unless retyped.
 */
export interface AppFetchResponseMapping {
  /** Path to the message array; empty means the response is a bare array. */
  messagesPath: string;
  /** Path to the continuation token; read only in cursor pagination. */
  nextCursorPath: string;
  /** Where each Xyne field lives on the app's item. Dot paths. */
  fields: {
    externalId: string;
    externalThreadId: string;
    subject: string;
    body: string;
    senderEmail: string;
    senderName: string;
    recipients: string;
    sentAt: string;
    /** Optional: a record of the app's form field keys to values. */
    additionalFormFields: string;
    /** Optional: an array of `{ fileName, fileUrl, mimeType?, size? }`. */
    attachments: string;
  };
}

export interface AppFetchConfig {
  url: string;
  method: AppFetchMethod;
  headers?: Record<string, string>;
  secretHeaders?: string[];
  encoding: 'JSON' | 'FORM' | 'RAW';
  body?: string;
  timeoutMs: number;
  /** `cursor` echoes the app's token; `offset` advances a counter and stops on an empty page. */
  pagination: 'cursor' | 'offset';
  /** Page size for offset pagination — sent as {{fetch.limit}} and used as the increment. */
  pageSize: number;
  response: AppFetchResponseMapping;
}

export interface FetchConfigResponse {
  configured: boolean;
  config: AppFetchConfig | null;
  /** A stored config the server could not parse — it must be re-saved. */
  invalid?: boolean;
  error?: string;
}

/** What the app was actually sent, echoed back so a failure can be diagnosed. */
export interface FetchConfigTestRequestPreview {
  url: string;
  method: AppFetchMethod;
  body: string | null;
}

export type FetchConfigTestResult =
  | {
      ok: true;
      status: number;
      durationMs: number;
      messageCount: number;
      hasNextCursor: boolean;
      sampleMessage: unknown;
      sent: FetchConfigTestRequestPreview;
    }
  | {
      ok: false;
      /** Where it broke: could not connect, a non-2xx, or a 2xx that broke the contract. */
      stage: 'transport' | 'response' | 'contract';
      status?: number;
      durationMs?: number;
      error: string;
      responsePreview?: string;
      sent: FetchConfigTestRequestPreview;
    };

export interface AttachedResource {
  id: string;
  name: string;
}

export interface BotChannel {
  id: string;
  name: string;
  visibility: string;
  projectId: string;
}

export interface ProjectBoard {
  id: string;
  name: string;
  projectId: string;
}

export interface IncomingWebhook {
  id: string;
  name: string;
  channelId: string;
  channelName: string;
  channelVisibility: string;
  boardId?: string | null;
  boardName?: string | null;
  type: 'SLACK' | 'SENTINELONE' | 'AMAZON_SNS' | 'PINGDOM' | 'GCP' | 'HUBSPOT';
  action: AppIncomingWebhookAction;
  isActive: boolean;
  createdAt: string;
  webhookUrl: string;
}

export interface CreateIncomingWebhookRequest {
  installedAppId: string;
  channelId: string;
  boardId?: string;
  name: string;
  type: 'SLACK' | 'SENTINELONE' | 'AMAZON_SNS' | 'PINGDOM' | 'GCP' | 'HUBSPOT';
  action?: AppIncomingWebhookAction;
}

export type { CommandType, CommandAccessibility };

export interface AppCommand {
  id: string;
  appId: string;
  commandName: string;
  description: string;
  commandType: CommandType;
  commandAccessibility: CommandAccessibility;
  /** @deprecated use commandAccessibility */
  isForThread: boolean;
  /** @deprecated use commandAccessibility */
  isForChat: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AppCommandWithApp extends AppCommand {
  appName: string;
}

export interface UpsertCommandRequest {
  commandName: string;
  description: string;
  commandType: CommandType;
  commandAccessibility: CommandAccessibility;
}

// Shortcut aliases — kept so UI components require no changes
export type ShortcutType = 'GLOBAL' | 'MESSAGE';
export type AppShortcut = AppCommand;
export type AppShortcutWithApp = AppCommandWithApp;
export interface UpsertShortcutRequest {
  commandName: string; // callbackId stored as commandName
  description: string;
  shortcutType?: ShortcutType; // mapped to commandAccessibility on send
}

export interface AppPermission {
  id: string;
  name: string;
  type: string;
  description: string | null;
}

export interface AppSearchHit {
  docId: string;
  name: string;
  description: string;
  createdBy: string;
  orgId: string;
  orgName: string;
  scope: string;
  version: number;
  createdAt: number;
  relevance: number;
  // Install state, scoped to the caller's workspace (resolved from the DB server-side).
  installed: boolean;
  installedAppId: string | null;
  installedVersion: number | null;
  webhookUrl: string | null;
  botUserId: string | null;
}

export type AppsView = 'installed' | 'org' | 'marketplace';
interface GrantedPermissionsResponse {
  permissions: string[];
  permissionsPending: boolean;
  statuses: { scope: string; status: string }[];
}
function extractGrantedFrom403(err: unknown): GrantedPermissionsResponse | null {
  const e = err as {
    status?: number;
    responseData?: Partial<GrantedPermissionsResponse>;
    response?: { status?: number; data?: Partial<GrantedPermissionsResponse> };
  };
  const status = e?.status ?? e?.response?.status;
  const data = e?.responseData ?? e?.response?.data;
  if (status === 403 && data) {
    return {
      permissions: data.permissions ?? [],
      permissionsPending: data.permissionsPending ?? false,
      statuses: data.statuses ?? [],
    };
  }
  return null;
}

export class AppsService {
  async createApp(data: CreateAppRequest): Promise<App> {
    const response = await apiInstance.post<App>('/app-management/create', data);
    return response.data;
  }

  /**
   * App search via Vespa (`app` schema), scoped to one of the three Apps views
   * (Installed / Org / Marketplace). Returns ranked hits (with workspace-scoped
   * install state + owning-org attribution) and the total match count.
   */
  async search(
    query: string,
    view: AppsView,
    limit = 50,
    offset = 0,
  ): Promise<{ results: AppSearchHit[]; total: number }> {
    const response = await apiInstance.get<{
      success: boolean;
      results: AppSearchHit[];
      total: number;
    }>('/vespaSearch', { params: { q: query, apps: 'xyneapp', view, limit, offset } });
    return { results: response.data?.results ?? [], total: response.data?.total ?? 0 };
  }

  private pageParams(limit: number, cursor: AppsPageCursor | null): Record<string, string | number> {
    return {
      limit,
      ...(cursor && { cursorCreatedAt: cursor.createdAt, cursorId: cursor.id }),
    };
  }

  /** ORG-scoped apps of the caller's own org, newest first. */
  async listOrgApps(limit: number, cursor: AppsPageCursor | null): Promise<AppListItem[]> {
    const response = await apiInstance.get<{ apps: AppListItem[] }>('/app-management/list/org', {
      params: this.pageParams(limit, cursor),
    });
    return response.data.apps;
  }

  /** GLOBAL (marketplace) apps, newest first. */
  async listMarketplaceApps(limit: number, cursor: AppsPageCursor | null): Promise<AppListItem[]> {
    const response = await apiInstance.get<{ apps: AppListItem[] }>(
      '/app-management/list/marketplace',
      { params: this.pageParams(limit, cursor) },
    );
    return response.data.apps;
  }

  /** The installs in the caller's workspace, newest first, each with its app. */
  async listInstalledApps(
    limit: number,
    cursor: AppsPageCursor | null,
  ): Promise<InstalledAppListItem[]> {
    const response = await apiInstance.get<{ installedApps: InstalledAppListItem[] }>(
      '/app-management/list/installed',
      { params: this.pageParams(limit, cursor) },
    );
    return response.data.installedApps;
  }

  /** Edit the app template (its creator only); bumps the version so installs see an Update prompt. */
  async editApp(appId: string, data: UpdateAppRequest): Promise<AppListItem> {
    const response = await apiInstance.post<AppListItem>(`/app-management/update/${appId}`, data);
    return response.data;
  }

  async installApp(appId: string): Promise<InstallAppResponse> {
    const response = await apiInstance.post<InstallAppResponse>(`/app-management/install/${appId}`);
    return response.data;
  }

  // Update = re-install into the current workspace (pulls the latest app snapshot + version).
  async updateApp(appId: string): Promise<InstallAppResponse> {
    const response = await apiInstance.post<InstallAppResponse>(`/app-management/install/${appId}`);
    return response.data;
  }

  // Promote an ORG app to GLOBAL (marketplace). XYNE-APPS admin only (enforced server-side).
  async promoteApp(appId: string): Promise<App> {
    const response = await apiInstance.post<App>(`/app-management/promote/${appId}`);
    return response.data;
  }

  async regenerateJwt(appId: string): Promise<InstallAppResponse> {
    const response = await apiInstance.post<InstallAppResponse>(
      `/app-management/regenerate-jwt/${appId}`,
    );
    return response.data;
  }

  async getBotChannels(appId: string): Promise<BotChannel[]> {
    const response = await apiInstance.get<{ channels: BotChannel[] }>(
      `/app-management/bot-channels/${appId}`,
    );
    return response.data.channels;
  }

  async getProjectBoards(projectId: string): Promise<ProjectBoard[]> {
    const response = await apiInstance.get<{ boards: ProjectBoard[] }>(
      `/app-management/project-boards/${projectId}`,
    );
    return response.data.boards;
  }

  /**
   * Resolve org ids -> org names (for "Created by" attribution on cross-workspace/cross-org apps,
   * which can't be resolved client-side because org data is org-scoped). Returns {} on empty input.
   */
  async getOrgNames(orgIds: string[]): Promise<Record<string, string>> {
    if (orgIds.length === 0) return {};
    const response = await apiInstance.post<{ orgNames: Record<string, string> }>(
      '/app-management/org-names',
      { orgIds },
    );
    return response.data.orgNames;
  }

  async createIncomingWebhook(data: CreateIncomingWebhookRequest): Promise<IncomingWebhook> {
    const response = await apiInstance.post<IncomingWebhook>(
      '/app-management/incoming-webhooks',
      data,
    );
    return response.data;
  }

  async getIncomingWebhooks(
    installedAppId: string,
    params?: { limit?: number; offset?: number; includeInactive?: boolean },
  ): Promise<{ webhooks: IncomingWebhook[]; total: number; limit: number; offset: number }> {
    const response = await apiInstance.get<{
      webhooks: IncomingWebhook[];
      total: number;
      limit: number;
      offset: number;
    }>(`/app-management/incoming-webhooks/${installedAppId}`, { params });
    return response.data;
  }

  async updateIncomingWebhook(webhookId: string, data: { name: string }): Promise<void> {
    await apiInstance.patch(`/app-management/incoming-webhooks/${webhookId}`, data);
  }

  async revokeIncomingWebhook(webhookId: string): Promise<void> {
    await apiInstance.post(`/app-management/incoming-webhooks/${webhookId}/revoke`);
  }

  async getSigningSecret(appId: string): Promise<{ signingSecret: string }> {
    const response = await apiInstance.post<{ signingSecret: string }>(
      `/app-management/signing-secret/${appId}`,
    );
    return response.data;
  }

  async uploadBotPicture(appId: string, file: File): Promise<{ picture: string }> {
    const formData = new FormData();
    formData.append('picture', file);
    const response = await apiInstance.post<{ picture: string }>(
      `/app-management/upload-picture/${appId}`,
      formData,
      {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      },
    );
    return response.data;
  }

  async getCommands(appId: string): Promise<AppCommand[]> {
    const response = await apiInstance.get<AppCommand[]>(`/app-management/${appId}/commands`, {
      params: { commandType: CommandType.COMMAND },
    });
    return response.data;
  }

  /** Create a new command. POST → 409 if the name is already taken. */
  async createCommand(appId: string, data: UpsertCommandRequest): Promise<AppCommand> {
    const response = await apiInstance.post<AppCommand>(`/app-management/${appId}/commands`, data);
    return response.data;
  }

  /** Update an existing command. PUT → 404 if it doesn't exist. */
  async updateCommand(appId: string, data: UpsertCommandRequest): Promise<AppCommand> {
    const response = await apiInstance.put<AppCommand>(`/app-management/${appId}/commands`, data);
    return response.data;
  }

  async deleteCommand(appId: string, commandName: string): Promise<void> {
    await apiInstance.delete(`/app-management/${appId}/commands/${commandName}`, {
      params: { commandType: CommandType.COMMAND },
    });
  }

  async getChannelCommands(
    channelId: string,
    filter?: { commandAccessibility?: CommandAccessibility },
  ): Promise<AppCommand[]> {
    const params: Record<string, string> = { commandType: CommandType.COMMAND };
    if (filter?.commandAccessibility) params['commandAccessibility'] = filter.commandAccessibility;
    const response = await apiInstance.get<AppCommand[]>(
      `/app-management/channel/${channelId}/commands`,
      {
        params,
      },
    );
    return response.data;
  }

  async executeCommandAction(
    channelId: string,
    commandName: string,
    conversationId?: string | null,
    text?: string,
  ): Promise<void> {
    await apiInstance.post(`/app-management/channel/${channelId}/command`, {
      commandName,
      commandType: CommandType.COMMAND,
      conversationId: conversationId ?? null,
      text: text ?? null,
    });
  }

  // ─── Shortcuts ─────────────────────────────────────────────────────────────
  // All shortcut operations use the same /commands routes with commandType=SHORTCUT.
  // Method signatures are kept identical so UI components require no changes.

  async getShortcuts(appId: string): Promise<AppShortcut[]> {
    const response = await apiInstance.get<AppShortcut[]>(`/app-management/${appId}/commands`, {
      params: { commandType: CommandType.SHORTCUT },
    });
    return response.data;
  }

  // Map a shortcut request → the command payload the API expects (commandType=SHORTCUT,
  // shortcutType → commandAccessibility).
  private toShortcutPayload(data: UpsertShortcutRequest): UpsertCommandRequest {
    const accessibilityMap: Record<string, CommandAccessibility> = {
      GLOBAL: CommandAccessibility.GLOBAL,
      MESSAGE: CommandAccessibility.MESSAGE,
    };
    return {
      commandName: data.commandName,
      description: data.description,
      commandType: CommandType.SHORTCUT,
      commandAccessibility:
        accessibilityMap[data.shortcutType ?? 'GLOBAL'] ?? CommandAccessibility.GLOBAL,
    };
  }

  /** Create a new shortcut. POST → 409 if the name is already taken. */
  async createShortcut(appId: string, data: UpsertShortcutRequest): Promise<AppShortcut> {
    const response = await apiInstance.post<AppShortcut>(
      `/app-management/${appId}/commands`,
      this.toShortcutPayload(data),
    );
    return response.data;
  }

  /** Update an existing shortcut. PUT → 404 if it doesn't exist. */
  async updateShortcut(appId: string, data: UpsertShortcutRequest): Promise<AppShortcut> {
    const response = await apiInstance.put<AppShortcut>(
      `/app-management/${appId}/commands`,
      this.toShortcutPayload(data),
    );
    return response.data;
  }

  async deleteShortcut(appId: string, callbackId: string): Promise<void> {
    await apiInstance.delete(`/app-management/${appId}/commands/${callbackId}`, {
      params: { commandType: CommandType.SHORTCUT },
    });
  }

  async getChannelShortcuts(
    channelId: string,
    filter?: { type?: ShortcutType },
  ): Promise<AppShortcutWithApp[]> {
    const params: Record<string, string> = { commandType: CommandType.SHORTCUT };
    if (filter?.type) params['commandAccessibility'] = filter.type; // GLOBAL | MESSAGE maps 1:1
    const response = await apiInstance.get<AppShortcutWithApp[]>(
      `/app-management/channel/${channelId}/commands`,
      { params },
    );
    return response.data;
  }

  async executeShortcutAction(
    channelId: string,
    callbackId: string,
    conversationId?: string | null,
    messageText?: string,
    messageId?: string,
  ): Promise<void> {
    await apiInstance.post(`/app-management/channel/${channelId}/command`, {
      commandName: callbackId,
      commandType: CommandType.SHORTCUT,
      conversationId: conversationId ?? null,
      messageText: messageText ?? '',
      messageId,
    });
  }

  // ─── Permission management ──────────────────────────────────────────────────

  /** List every permission in the registry (for the selection UI). */
  async getAvailablePermissions(): Promise<AppPermission[]> {
    const response = await apiInstance.get<{ permissions: AppPermission[] }>(
      '/app-management/permissions',
    );
    return response.data.permissions;
  }

  /** Get the permission names currently granted to an app, along with per-permission statuses. */
  async getGrantedPermissions(appId: string): Promise<GrantedPermissionsResponse> {
    try {
      const response = await apiInstance.get<GrantedPermissionsResponse>(
        `/app-management/permissions/${appId}`,
      );
      return response.data;
    } catch (err: unknown) {
      const body = extractGrantedFrom403(err);
      if (body) return body;
      throw err;
    }
  }

  /** Replace the TEMPLATE permissions for an app (Org/Marketplace edit, creator). */
  async setPermissions(appId: string, permissions: string[]): Promise<void> {
    await apiInstance.post(`/app-management/permissions/${appId}`, { permissions });
  }

  // ─── Per-install edits (Installed screen, workspace admin) ───────────────────

  /** Update the caller's install (webhook URL only). Scoped server-side to the workspace. */
  async updateInstalledApp(
    installedAppId: string,
    data: { webhookUrl?: string },
  ): Promise<{ webhookUrl: string | null }> {
    const response = await apiInstance.patch<{ webhookUrl: string | null }>(
      `/app-management/installed/${installedAppId}`,
      data,
    );
    return response.data;
  }

  /**
   * Read this install's App Desk history fetch config. When none is stored,
   * `configured` is false and `config` carries a suggestion derived from the
   * install's webhook URL, so the form opens pre-filled rather than blank.
   * `invalid` marks a stored config the server could no longer parse.
   */
  async getFetchConfig(installedAppId: string): Promise<FetchConfigResponse> {
    const response = await apiInstance.get<FetchConfigResponse>(
      `/app-management/installed/${installedAppId}/fetch-config`,
    );
    return response.data;
  }

  /** Replace this install's fetch config. Validated server-side before it is stored. */
  async saveFetchConfig(
    installedAppId: string,
    config: AppFetchConfig,
  ): Promise<{ configured: true; config: AppFetchConfig }> {
    const response = await apiInstance.put<{ configured: true; config: AppFetchConfig }>(
      `/app-management/installed/${installedAppId}/fetch-config`,
      config,
    );
    return response.data;
  }

  /** Clear the config, disabling history pulls for this install. */
  async deleteFetchConfig(installedAppId: string): Promise<void> {
    await apiInstance.delete(`/app-management/installed/${installedAppId}/fetch-config`);
  }

  /**
   * Send one real signed request for a single message and report what came back,
   * ingesting nothing. Pass `config` to test unsaved form state; omit it to test
   * what is stored. A failed test resolves — it does not throw — so the caller
   * renders the diagnosis rather than a generic error.
   */
  async testFetchConfig(
    installedAppId: string,
    options?: { config?: AppFetchConfig; channelId?: string },
  ): Promise<FetchConfigTestResult> {
    const response = await apiInstance.post<FetchConfigTestResult>(
      `/app-management/installed/${installedAppId}/fetch-config/test`,
      options ?? {},
    );
    return response.data;
  }

  /** Read the INSTALL's scoped permissions (installed_app_permissions) with statuses. */
  async getInstalledPermissions(installedAppId: string): Promise<GrantedPermissionsResponse> {
    try {
      const response = await apiInstance.get<GrantedPermissionsResponse>(
        `/app-management/installed/${installedAppId}/permissions`,
      );
      return response.data;
    } catch (err: unknown) {
      const body = extractGrantedFrom403(err);
      if (body) return body;
      throw err;
    }
  }

  /** Replace the INSTALL's scoped permissions (installed_app_permissions). */
  async setInstalledPermissions(installedAppId: string, permissions: string[]): Promise<void> {
    await apiInstance.post(`/app-management/installed/${installedAppId}/permissions`, {
      permissions,
    });
  }

  /**
   * Activate the INSTALL's pending permission edits in place (UNAPPROVED → APPROVED, drop
   * PENDINGDELETE) without resetting to the app template. Backs "Apply & activate".
   */
  async activateInstalledPermissions(installedAppId: string): Promise<void> {
    await apiInstance.post(`/app-management/installed/${installedAppId}/permissions/activate`);
  }

  /**
   * Individual resources this install may act on — see the backend's
   * `attachableResources` registry for the kinds. Absent from the list means the app
   * cannot act on it; there is no approval step, changes take effect immediately.
   */
  async getInstalledResources(
    installedAppId: string,
    resourceType: string,
  ): Promise<AttachedResource[]> {
    const response = await apiInstance.get<{ items: AttachedResource[] }>(
      `/app-management/installed/${installedAppId}/resources/${resourceType}`,
    );
    return response.data.items;
  }

  /**
   * Apply just what the admin changed. A delta rather than the whole set, so a resource
   * attached by someone else while this page was open is not silently dropped. Returns
   * the attached set as the server now sees it.
   */
  async updateInstalledResources(
    installedAppId: string,
    resourceType: string,
    changes: { added: string[]; removed: string[] },
  ): Promise<AttachedResource[]> {
    const response = await apiInstance.patch<{ items: AttachedResource[] }>(
      `/app-management/installed/${installedAppId}/resources/${resourceType}`,
      changes,
    );
    return response.data.items;
  }

  /** Read-only snapshot of the install's commands/shortcuts. */
  async getInstalledCommands(
    installedAppId: string,
    commandType: CommandType = CommandType.COMMAND,
  ): Promise<AppCommand[]> {
    const response = await apiInstance.get<AppCommand[]>(
      `/app-management/installed/${installedAppId}/commands`,
      { params: { commandType } },
    );
    return response.data;
  }
}

export const appsService = new AppsService();
