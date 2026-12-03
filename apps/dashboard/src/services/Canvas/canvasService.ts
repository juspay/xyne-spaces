import { apiInstance } from '../clients/apiClient';
import { toast } from 'sonner';
import { getFileDimensions } from '../../components/ui/utils/files';
import { openCanvasSession } from './contentCipherSocket';

export interface YSweetAuthRequest {
  docId: string;
  channelId?: string;
  projectId?: string;
  folderId?: string;
  title?: string;
}

export interface CanvasOpenRequest extends YSweetAuthRequest {
  createCanvas?: boolean;
  migrate?: boolean;
}

export interface CreateCollaborativeCanvasRequest {
  id: string;
  title?: string;
  channelId?: string;
  projectId?: string;
  folderId?: string;
}

export interface YSweetAuthToken {
  url: string;
  baseUrl: string;
  docId: string;
  token?: string;
  authorization?: 'full' | 'read-only';
}

/** `POST /api/canvas/open` reply. `canvasContentKey` null = legacy plaintext canvas. */
interface CanvasOpenResponse extends Omit<YSweetAuthToken, 'token' | 'baseUrl'> {
  ticket: string;
  canvasContentKey: string | null;
  migrationEnabled?: boolean;
}

export interface CanvasFileUploadResponse {
  attachmentId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  thumbnailUrl?: string;
}

/**
 * Tickets are single use, but @y-sweet/client retries the same token 3 times before it fetches
 * a new one. Fetch a new ticket for any attempt that would reuse a spent one.
 */
export function fetchTicketPerAttempt(provider: object): void {
  const p = provider as unknown as {
    clientToken: YSweetAuthToken | null;
    ensureClientToken(): Promise<YSweetAuthToken>;
    attemptToConnect(token: YSweetAuthToken): Promise<boolean>;
  };
  const attempt = p.attemptToConnect.bind(p);
  const spent = new Set<string | undefined>();
  p.attemptToConnect = async (token): Promise<boolean> => {
    let next: YSweetAuthToken | null = token;
    if (spent.has(token.token)) {
      p.clientToken = null;
      // A throw here would end the provider's connect loop. A failed attempt keeps its backoff.
      next = await p.ensureClientToken().catch(() => null);
      if (!next) return false;
    }
    spent.add(next.token);
    return attempt(next);
  };
}

export class CanvasService {
  /** Ticket + CanvasContentKey (transit-wrapped); get-or-create with `createCanvas`. */
  async openCanvas(
    request: CanvasOpenRequest,
  ): Promise<YSweetAuthToken & { canvasContentKey: string | null; migrationEnabled?: boolean }> {
    const { data } = await apiInstance.post<CanvasOpenResponse>('/canvas/open', request);
    const { ticket, ...rest } = data;
    // `@y-sweet/sdk` types require `baseUrl`; the client only reads `url`.
    return { ...rest, baseUrl: '', token: ticket };
  }

  /** the old `/ysweet/auth` route, only for a legacy canvas on a backend without `/canvas/open`. */
  async getLegacyTicket(request: YSweetAuthRequest): Promise<YSweetAuthToken> {
    const { data } = await apiInstance.post<YSweetAuthToken & { nonce?: string }>('/ysweet/auth', {
      ...request,
      tokenType: 'ticket',
    });
    // A frame-encrypted socket (old y-sweet socket key): this bundle no longer speaks it.
    if (data.nonce) throw new Error('This canvas needs a newer backend');
    return data;
  }

  /** The canvas key only, for reads outside an open canvas. View access. */
  async getCanvasKey(docId: string): Promise<string | null> {
    const { data } = await apiInstance.post<{ canvasContentKey: string | null }>('/canvas/key', {
      docId,
    });
    return data.canvasContentKey;
  }

  async createCollaborativeCanvas(
    request: CreateCollaborativeCanvasRequest,
  ): Promise<YSweetAuthToken> {
    // Through the shared session: the editor and prefetch reuse this reply.
    const { token } = await openCanvasSession({
      docId: request.id,
      createCanvas: true,
      ...(request.channelId ? { channelId: request.channelId } : {}),
      ...(request.projectId ? { projectId: request.projectId } : {}),
      ...(request.folderId ? { folderId: request.folderId } : {}),
      title: request.title || 'Untitled Canvas',
    });
    return token;
  }

  async uploadCanvasFile(canvasId: string, file: File): Promise<string> {
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('canvasId', canvasId);

      // Extract dimensions for images/videos
      const dimensions = await getFileDimensions(file);
      if (dimensions) {
        formData.append('width', String(dimensions.width));
        formData.append('height', String(dimensions.height));
      }

      const response = await apiInstance.post<CanvasFileUploadResponse>('/canvas/upload', formData);

      return response.data.attachmentId;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to upload file to canvas';

      toast.error('Upload Failed', {
        description: errorMessage,
      });

      throw new Error(errorMessage);
    }
  }
}

export const canvasService = new CanvasService();
