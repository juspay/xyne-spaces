import axios, { AxiosResponse } from 'axios';
import { hasText, linkPreviewTemplate, UnreadableString } from '@xyne/spec';
import { linkPreviewDomainName } from '@xyne/transform';
import { serializeLinkPreviewMd } from '@xyne/shared';
import {logger} from '@/utils/logger';
import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';
import { composeBatch, composeSafe } from '@/services/encryption/unreadableBuilder';
import { resolveExternalHostPinned, pinnedAgentsFor } from '@/utils/ssrfGuard';
import { config } from '@/config/env';

/** An external page's preview, for the link-preview API: each field read from the page, sealed. */
export interface ExternalLinkMetadata {
  type?: 'external';
  url: string;
  title?: UnreadableString;
  description?: UnreadableString;
  siteName?: UnreadableString;
  image?: UnreadableString;
  favicon?: UnreadableString;
}

const PREVIEW_FIELDS = ['title', 'description', 'siteName', 'image', 'favicon'] as const;

function urlHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'invalid-url';
  }
}

export interface InternalLinkAttachment {
  id: string;
  entityType: string;
  entityId: string;
  storageProvider: string;
  originalFilename: string;
  mimetype: string;
  size: number;
  width?: number | null;
  height?: number | null;
  uploadedByUserId: string;
  createdAt: number;
  url: string;
  createdBy: string;
  metadata?: Record<string, unknown> | null;
  conversationId?: string | null;
  thumbnailUrl?: string | null;
}

export interface InternalMessageLinkMetadata {
  type: 'internal_message';
  url: string;
  messageId: string;
  channelId: string;
  channelName: string;
  channelScopeType?: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  content: string;
  timestamp: string;
  replyCount?: number;
  isDeleted?: boolean;
  hasAttachment?: boolean;
  attachments?: InternalLinkAttachment[];
  /** The original message's own link preview (if it had one) */
  nestedLinkPreview?: Record<string, unknown>;
  /** Ticket data if the linked conversation has an associated ticket */
  ticket?: Record<string, unknown>;
}

export type LinkMetadata = ExternalLinkMetadata | InternalMessageLinkMetadata;

/**
 * LinkPreviewService
 *
 * Fetches and extracts metadata from URLs for link previews
 * Supports Open Graph, Twitter Cards, and standard meta tags
 */
export class LinkPreviewService {
  private readonly USER_AGENT =
    'Mozilla/5.0 (compatible; XyneBot/1.0; +https://xyne.ai)';
  private readonly TIMEOUT = 10000; // 10 seconds
  private readonly MAX_CONTENT_LENGTH = 5 * 1024 * 1024; // 5MB

  /**
   * The page at `url`, sealed: through the egress gateway when it is on (each redirect hop is its
   * own request, which the gateway checks: https and a public address only), else the SSRF-guarded
   * direct fetch below. Its text is never read here: compose (linkPreview) reads it.
   */
  private async fetchPage(url: string, workspaceId: string): Promise<UnreadableString> {
    new URL(url);
    if (!isEgressGatewayOn()) {
      const response = await this.safeGet(url);
      return UnreadableString.make(typeof response.data === 'string' ? response.data : '');
    }
    const MAX_REDIRECTS = 5;
    let currentUrl = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await sendExternal({
        direct: { url: currentUrl, method: 'GET', headers: { 'User-Agent': this.USER_AGENT, Accept: 'text/html,application/xhtml+xml' } },
        // A GET sends none; the seal takes JSON.
        body: {},
        workspaceId,
        timeoutMs: this.TIMEOUT,
        operation: 'link-preview.page',
      });
      const location = response.headers?.location;
      if (response.status >= 300 && response.status < 400 && location) {
        // Resolve the (possibly relative) redirect target; the next request is checked again.
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (response.status < 200 || response.status >= 300) throw new Error(`Page answered ${response.status}`);
      // The page is one sealed text (a non-JSON answer).
      const { sealed } = await gatewayAnswerUnreadable('linkPreviewPage', { ...response, body: { html: response.body } }, workspaceId);
      return sealed.html ?? UnreadableString.make('');
    }
    throw new Error(`Too many redirects (> ${MAX_REDIRECTS})`);
  }

  /**
   * The stored link preview (`Message.link_preview_md`) of `url`: composed from the sealed page; the
   * domain alone when the page can't be read.
   */
  async previewMd(url: string, workspaceId: string): Promise<UnreadableString | string | null> {
    try {
      const html = await this.fetchPage(url, workspaceId);
      const built = await composeSafe({ template: linkPreviewTemplate, inputs: { html, url } }, { workspaceId });
      return built.unchanged ? null : built.value;
    } catch (error: any) {
      logger.error(`Failed to fetch link preview (previewMd) for host ${urlHost(url)}:`, error.message);
      const domain = linkPreviewDomainName(url);
      return serializeLinkPreviewMd({ url, title: domain, siteName: domain });
    }
  }

  /**
   * A link's preview for the link-preview API: each field composed from the sealed page (the
   * browser reads them); the domain alone when the page can't be read.
   */
  async fetchMetadata(url: string, workspaceId: string): Promise<LinkMetadata> {
    try {
      const html = await this.fetchPage(url, workspaceId);
      const built = await composeBatch(
        PREVIEW_FIELDS.map(field => ({ template: linkPreviewTemplate, inputs: { html, url, field } })),
        { workspaceId },
      );
      const metadata: ExternalLinkMetadata = { url };
      PREVIEW_FIELDS.forEach((field, index) => {
        const result = built[index];
        if (result && !result.unchanged && hasText(result.value)) metadata[field] = result.value;
      });
      return metadata;
    } catch (error: any) {
      logger.error(`Failed to fetch link preview (fetchMetadata) for host ${urlHost(url)}:`, error.message);
      // Return minimal metadata on error
      const domain = UnreadableString.make(linkPreviewDomainName(url));
      return { url, title: domain, siteName: domain };
    }
  }

  /**
   * SSRF-safe GET. Validates the scheme and host of the initial URL and of
   * every redirect target against the shared SSRF guard (blocks loopback,
   * RFC1918, link-local/metadata 169.254.0.0/16, *.svc.cluster.local, etc.),
   * following redirects manually so each hop is re-checked. Link previews have
   * no legitimate internal target, so internal hosts are always refused.
   *
   * DATA_SOURCE_ALLOW_PRIVATE_HOSTS is honoured only in local development — it
   * exists for dashboard data-source connectors, not link previews, and reading it
   * unqualified would disable this guard wherever a connector needs it. Mirrors
   * assertWebhookUrlSafe.
   */
  private async safeGet(initialUrl: string): Promise<AxiosResponse> {
    const MAX_REDIRECTS = 5;
    let currentUrl = initialUrl;
    const egressProxy = this.egressProxy();

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const parsed = new URL(currentUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Blocked non-http(s) scheme: ${parsed.protocol}`);
      }
      const allowPrivate = config.dataSource.allowPrivateHosts && config.env === 'development';
      const pinned = await resolveExternalHostPinned(parsed.hostname, allowPrivate);

      const response = await axios.get(currentUrl, {
        headers: {
          'User-Agent': this.USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
        },
        timeout: this.TIMEOUT,
        maxContentLength: this.MAX_CONTENT_LENGTH,
        maxRedirects: 0, // follow manually so each hop is re-validated above
        validateStatus: (status) => status >= 200 && status < 400,
        ...(egressProxy
          // Routed through the configured proxy, which makes the outbound
          // connection; per-address pinning applies to a direct connection only.
          ? { proxy: egressProxy }
          // Direct connection: connect to the validated addresses (anti-rebinding).
          : (pinned ? pinnedAgentsFor(parsed.hostname, pinned) : {})),
      });

      // Not a redirect → this is the final response.
      const location = response.headers['location'];
      if (response.status < 300 || response.status >= 400 || !location) {
        return response;
      }

      // Resolve the (possibly relative) redirect target and loop to re-check it.
      currentUrl = new URL(location, currentUrl).toString();
    }

    throw new Error(`Too many redirects (> ${MAX_REDIRECTS})`);
  }

  /**
   * Parsed forward-proxy for the preview fetch (LINK_PREVIEW_EGRESS_PROXY_URL), or
   * undefined when unset (direct connection).
   */
  private egressProxy(): { host: string; port: number; protocol: string } | undefined {
    const raw = config.linkPreview.egressProxyUrl;
    if (!raw) return undefined;
    try {
      const u = new URL(raw);
      const protocol = u.protocol.replace(/:$/, '');
      return {
        host: u.hostname,
        port: Number(u.port) || (protocol === 'https' ? 443 : 80),
        protocol,
      };
    } catch {
      logger.warn(`Invalid LINK_PREVIEW_EGRESS_PROXY_URL; ignoring and connecting directly: ${raw}`);
      return undefined;
    }
  }
}

export const linkPreviewService = new LinkPreviewService();
