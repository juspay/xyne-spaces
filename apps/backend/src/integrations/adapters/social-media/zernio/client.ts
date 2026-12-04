import { randomUUID } from 'crypto';
import axios, { type AxiosRequestConfig } from 'axios';
import { config } from '@/config/env';

const REQUEST_TIMEOUT_MS = 15_000;

export class ZernioApiError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly code: string | undefined,
    /** Meta's own message, when Zernio passed one through (e.g. "(#100) … not a valid comment ID"). */
    readonly platformMessage: string | undefined,
  ) {
    super(message);
    this.name = 'ZernioApiError';
  }
}

export interface ZernioAccount {
  _id: string;
  platform: string;
  platformUserId?: string;
  username?: string;
  displayName?: string;
  isActive?: boolean;
  profileId?: string | { _id: string; externalId?: string | null };
  metadata?: { selectedPageId?: string; selectedPageName?: string; loginMethod?: string };
}

export interface ZernioProfile {
  _id: string;
  name: string;
  externalId?: string | null;
}

// Shapes of Zernio's inbox read API (only the fields the poller uses).
export interface ZernioApiConversation {
  id: string; // the platform participant id on Facebook/Instagram
  participantId?: string;
  participantName?: string | null;
  participantUsername?: string | null;
  updatedAt?: string;
}

export interface ZernioApiMessage {
  id: string; // Meta's message id, the same as a webhook's platformMessageId
  conversationId?: string;
  message?: string | null;
  senderId?: string;
  senderName?: string | null;
  direction?: 'incoming' | 'outgoing';
  createdAt?: string;
  attachments?: Array<{ type?: string; originalType?: string; url?: string | null }>;
  isDeleted?: boolean;
}

export interface ZernioApiPost {
  id: string; // platform post id
  commentCount?: number;
  permalink?: string | null;
}

export interface ZernioApiComment {
  id: string;
  message?: string | null;
  createdTime?: string;
  from?: { id?: string; name?: string | null; username?: string | null; isOwner?: boolean };
  parentId?: string | null;
  replies?: ZernioApiComment[];
}

export interface ZernioApiMention {
  id: string;
  platform: string;
  type?: string | null;
  mediaId?: string | null;
  postId?: string | null;
  commentId?: string | null;
  content?: string | null;
  authorName?: string | null;
  authorUsername?: string | null;
  publishedAt?: string;
}

/** Facebook accounts report `{userId}:page:{pageId}` as platformUserId; the Page id is what we key on. */
export function zernioPlatformId(account: ZernioAccount): string | undefined {
  if (account.platform === 'facebook') {
    return account.metadata?.selectedPageId ?? account.platformUserId?.split(':page:')[1];
  }
  return account.platformUserId;
}

export function zernioAccountProfileId(account: ZernioAccount): string | undefined {
  return typeof account.profileId === 'string' ? account.profileId : account.profileId?._id;
}

class ZernioClient {
  private async request<T>(options: AxiosRequestConfig, idempotent = false): Promise<T> {
    if (!config.ZERNIO_API_KEY) {
      throw new ZernioApiError('ZERNIO_API_KEY is not configured', undefined, 'not_configured', undefined);
    }
    try {
      const response = await axios.request<T>({
        baseURL: config.ZERNIO_API_BASE_URL,
        timeout: REQUEST_TIMEOUT_MS,
        ...options,
        headers: {
          Authorization: `Bearer ${config.ZERNIO_API_KEY}`,
          // A send is never retried by us, but the key still stops Zernio double-posting if its
          // own edge retries the request.
          ...(idempotent && { 'Idempotency-Key': randomUUID() }),
          ...options.headers,
        },
      });
      return response.data;
    } catch (error) {
      if (!axios.isAxiosError(error)) throw error;
      const body = error.response?.data as
        | { error?: string; message?: string; code?: string; platformError?: { message?: string } }
        | undefined;
      throw new ZernioApiError(
        body?.error ?? body?.message ?? error.message,
        error.response?.status,
        body?.code,
        body?.platformError?.message,
      );
    }
  }

  async getAccount(accountId: string): Promise<ZernioAccount> {
    const body = await this.request<{ account: ZernioAccount }>({
      method: 'GET',
      url: `/accounts/${encodeURIComponent(accountId)}`,
    });
    return body.account;
  }

  /** One Zernio profile per workspace, found by externalId = workspaceId. */
  async ensureProfile(workspaceId: string, name: string): Promise<ZernioProfile> {
    const existing = await this.request<{ profiles: ZernioProfile[] }>({
      method: 'GET',
      url: '/profiles',
      params: { externalId: workspaceId },
    });
    if (existing.profiles?.[0]) return existing.profiles[0];
    try {
      const created = await this.request<{ profile: ZernioProfile }>(
        { method: 'POST', url: '/profiles', data: { name, externalId: workspaceId } },
        true,
      );
      return created.profile;
    } catch (error) {
      // Two connects raced to create it; the other one won.
      if (error instanceof ZernioApiError && error.status === 409) {
        const again = await this.request<{ profiles: ZernioProfile[] }>({
          method: 'GET',
          url: '/profiles',
          params: { externalId: workspaceId },
        });
        if (again.profiles?.[0]) return again.profiles[0];
      }
      throw error;
    }
  }

  async getConnectUrl(params: {
    platform: 'facebook' | 'instagram';
    profileId: string;
    redirectUrl: string;
    reconnectAccountId?: string;
  }): Promise<string> {
    const body = await this.request<{ authUrl: string }>({
      method: 'GET',
      url: `/connect/${params.platform}`,
      params: {
        profileId: params.profileId,
        redirect_url: params.redirectUrl,
        // Facebook Login is what lets Instagram deliver @mentions.
        ...(params.platform === 'instagram' && { loginMethod: 'facebook_login' }),
        ...(params.reconnectAccountId && { reconnectAccountId: params.reconnectAccountId }),
      },
    });
    return body.authUrl;
  }

  // ── Reads used by the poller ────────────────────────────────────────────────────────────

  /** Conversations written at or after `updatedSince` (Zernio's change feed). */
  async listConversations(params: {
    accountId: string;
    updatedSince: string;
    cursor?: string;
  }): Promise<{ data: ZernioApiConversation[]; nextCursor: string | null }> {
    const body = await this.request<{ data?: ZernioApiConversation[]; pagination?: { nextCursor?: string | null } }>({
      method: 'GET',
      url: '/inbox/conversations',
      params: { accountId: params.accountId, updatedSince: params.updatedSince, limit: 100, cursor: params.cursor },
    });
    return { data: body.data ?? [], nextCursor: body.pagination?.nextCursor ?? null };
  }

  /** Newest first. */
  async listMessages(params: {
    accountId: string;
    conversationId: string;
    cursor?: string;
  }): Promise<{ messages: ZernioApiMessage[]; nextCursor: string | null }> {
    const body = await this.request<{ messages?: ZernioApiMessage[]; pagination?: { nextCursor?: string | null } }>({
      method: 'GET',
      url: `/inbox/conversations/${encodeURIComponent(params.conversationId)}/messages`,
      params: { accountId: params.accountId, sortOrder: 'desc', limit: 50, cursor: params.cursor },
    });
    return { messages: body.messages ?? [], nextCursor: body.pagination?.nextCursor ?? null };
  }

  /** The account's most recent posts that have comments. */
  async listCommentedPosts(accountId: string): Promise<ZernioApiPost[]> {
    const body = await this.request<{ data?: ZernioApiPost[] }>({
      method: 'GET',
      url: '/inbox/comments',
      params: { accountId, minComments: 1, limit: 25, view: 'summary' },
    });
    return body.data ?? [];
  }

  /** Top-level comments of a post, each with (some of) its replies. */
  async listPostComments(params: {
    accountId: string;
    postId: string;
    cursor?: string;
  }): Promise<{ comments: ZernioApiComment[]; nextCursor: string | null }> {
    const body = await this.request<{
      comments?: ZernioApiComment[];
      pagination?: { hasMore?: boolean; cursor?: string | null };
    }>({
      method: 'GET',
      url: `/inbox/comments/${encodeURIComponent(params.postId)}`,
      params: { accountId: params.accountId, limit: 50, cursor: params.cursor },
    });
    return {
      comments: body.comments ?? [],
      nextCursor: body.pagination?.hasMore ? (body.pagination.cursor ?? null) : null,
    };
  }

  /** Newest first. */
  async listMentions(params: {
    accountId: string;
    cursor?: string;
  }): Promise<{ data: ZernioApiMention[]; nextCursor: string | null }> {
    const body = await this.request<{ data?: ZernioApiMention[]; pagination?: { hasMore?: boolean; cursor?: string | null } }>({
      method: 'GET',
      url: '/inbox/mentions',
      params: { accountId: params.accountId, sortOrder: 'desc', limit: 50, cursor: params.cursor },
    });
    return {
      data: body.data ?? [],
      nextCursor: body.pagination?.hasMore ? (body.pagination.cursor ?? null) : null,
    };
  }

  /** `conversationId` may be Zernio's id or the platform one (PSID / IGSID); both resolve. */
  async sendMessage(params: {
    accountId: string;
    conversationId: string;
    message: string;
    humanAgent?: boolean;
  }): Promise<{ messageId: string }> {
    const body = await this.request<{ data?: { messageId?: string }; messageId?: string }>(
      {
        method: 'POST',
        url: `/inbox/conversations/${encodeURIComponent(params.conversationId)}/messages`,
        data: {
          accountId: params.accountId,
          message: params.message,
          ...(params.humanAgent && { messagingType: 'MESSAGE_TAG', messageTag: 'HUMAN_AGENT' }),
        },
      },
      true,
    );
    const messageId = body.data?.messageId ?? body.messageId;
    if (!messageId) throw new ZernioApiError('Zernio returned no message id', undefined, undefined, undefined);
    return { messageId };
  }

  async replyToComment(params: {
    accountId: string;
    postId: string;
    commentId: string;
    message: string;
  }): Promise<{ commentId: string }> {
    const body = await this.request<{ data?: { commentId?: string } }>(
      {
        method: 'POST',
        url: `/inbox/comments/${encodeURIComponent(params.postId)}`,
        data: { accountId: params.accountId, commentId: params.commentId, message: params.message },
      },
      true,
    );
    const commentId = body.data?.commentId;
    if (!commentId) throw new ZernioApiError('Zernio returned no comment id', undefined, undefined, undefined);
    return { commentId };
  }

  async replyToMention(params: {
    accountId: string;
    mediaId: string;
    commentId: string;
    message: string;
  }): Promise<{ id: string }> {
    const body = await this.request<{ id?: string }>(
      {
        method: 'POST',
        url: '/inbox/mentions/reply',
        data: params,
      },
      true,
    );
    if (!body.id) throw new ZernioApiError('Zernio returned no reply id', undefined, undefined, undefined);
    return { id: body.id };
  }
}

export const zernioClient = new ZernioClient();
