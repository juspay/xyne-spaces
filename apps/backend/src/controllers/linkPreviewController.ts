import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { linkPreviewService } from '../services/linkPreviewService';
import { logger } from '../utils/logger';

export class LinkPreviewController {
  /**
   * Fetch link preview metadata for a URL
   * POST /api/link-preview
   * Body: { url: string }
   */
  fetchPreview = controller(api.linkPreview.fetch, async (input) => {
    try {
      const { url } = input.body;

      if (!url || typeof url !== 'string') {
        throw new ContractError(400, {
          success: false,
          error: 'URL is required',
        });
      }

      // Validate URL format
      try {
        new URL(url);
      } catch (error) {
        throw new ContractError(400, {
          success: false,
          error: 'Invalid URL format',
        });
      }

      logger.info(`Fetching link preview for host: ${new URL(url).hostname}`);

      // Fetch metadata
      const workspaceId = input.user?.workspaceId;
      if (!workspaceId) throw new ContractError(401, { success: false, error: 'User not authenticated' });
      const metadata = await linkPreviewService.fetchMetadata(url, workspaceId);

      return {
        success: true as const,
        data: metadata,
      };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      // Log the detail server-side; return a static message rather than echoing
      // error.message (keeps the response shape, avoids reflecting internals).
      logger.error('Error fetching link preview:', error);
      throw new ContractError(500, {
        success: false,
        error: 'Failed to fetch link preview',
        message: 'Failed to fetch link preview',
      });
    }
  });
}

export const linkPreviewController = new LinkPreviewController();
