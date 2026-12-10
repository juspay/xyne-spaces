import { WorkspaceRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { logger } from '@/utils/logger';
import {
  SearchFeedbackUnavailableError,
  searchFeedbackService,
} from '@/services/searchFeedbackService';
import {
  SEARCH_FEEDBACK_SOURCES,
  type SearchFeedbackSource,
} from '@/services/searchFeedbackMessage';
import { ContractError, controller } from '@/framework/api';
import { searchFeedbackLimiter } from '@/middleware/rateLimiters';

/** Input size limits, so a huge paste can't produce an unreadable message. */
const MAX_FEEDBACK_LENGTH = 2000;
const MAX_QUERY_LENGTH = 500;
const MAX_FILTER_LABEL_LENGTH = 120;
const MAX_FILTERS = 25;
const MAX_SORT_LENGTH = 60;

export class SearchFeedbackController {
  /** GET /api/search-feedback/target — where this user's feedback will be posted. */
  target = controller(api.searchFeedback.target, async (input) => {
    try {
      const user = input.user;
      if (!user?.id || !user.workspaceId) {
        throw new ContractError(401, { success: false, error: 'Unauthorized' });
      }
      const data = await searchFeedbackService.getTargetDisplay(user.workspaceId);
      return { success: true, data };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      // Treat as not set up: the buttons hide, the same as when posting can't resolve a target.
      logger.error('[SearchFeedback] Failed to resolve target for display:', error);
      return { success: true, data: { enabled: false, channelName: null, groupHandle: null } };
    }
  });

  /**
   * Post search feedback into the feedback channel.
   * POST /api/search-feedback
   * Body: {
   *   query?: string, feedback?: string, source: 'cmdk' | 'search_results',
   *   filters?: string[], sort?: string
   * }
   */
  submit = controller(
    api.searchFeedback.submit,
    {
      rateLimit: searchFeedbackLimiter,
      // A body that is not an object (a JSON array) carried no query or feedback.
      invalidRequest: () => new ContractError(400, { success: false, error: 'A search query or feedback is required' }),
    },
    async (input) => {
    try {
      const user = input.user;
      if (!user?.id || !user.workspaceId) {
        throw new ContractError(401, { success: false, error: 'Unauthorized' });
      }

      // Guests can't post: feedback goes to an internal channel and pings the whole group.
      if (user.role === WorkspaceRole.GUEST) {
        throw new ContractError(403, { success: false, error: 'Guests cannot post search feedback' });
      }

      const { query, feedback, source, filters, sort } = input.body ?? {};

      // Either a query or a comment is enough; reject only when both are empty.
      const safeQuery = typeof query === 'string' ? query.trim().slice(0, MAX_QUERY_LENGTH) : '';
      const safeFeedback =
        typeof feedback === 'string' ? feedback.trim().slice(0, MAX_FEEDBACK_LENGTH) : '';
      if (!safeQuery && !safeFeedback) {
        throw new ContractError(400, { success: false, error: 'A search query or feedback is required' });
      }

      if (!SEARCH_FEEDBACK_SOURCES.includes(source as SearchFeedbackSource)) {
        throw new ContractError(400, { success: false, error: 'Invalid feedback source' });
      }

      // Filters and sort are display-only, so bad values are dropped instead of failing the request.
      const safeFilters = Array.isArray(filters)
        ? filters
            .filter((f): f is string => typeof f === 'string' && f.trim() !== '')
            .slice(0, MAX_FILTERS)
            .map((f) => f.trim().slice(0, MAX_FILTER_LABEL_LENGTH))
        : [];

      const safeSort =
        typeof sort === 'string' && sort.trim() !== ''
          ? sort.trim().slice(0, MAX_SORT_LENGTH)
          : undefined;

      await searchFeedbackService.postFeedback({
        userId: user.id,
        workspaceId: user.workspaceId,
        query: safeQuery,
        feedback: safeFeedback,
        filters: safeFilters,
        ...(safeSort ? { sort: safeSort } : {}),
        source: source as SearchFeedbackSource,
      });

      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof SearchFeedbackUnavailableError) {
        throw new ContractError(409, { success: false, error: error.message });
      }
      logger.error('[SearchFeedback] Failed to submit feedback:', error);
      throw new ContractError(500, { success: false, error: 'Failed to submit feedback' });
    }
    },
  );
}

export const searchFeedbackController = new SearchFeedbackController();
