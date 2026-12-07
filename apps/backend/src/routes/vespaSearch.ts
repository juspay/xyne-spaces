import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { searchHandler } from '../services/vespaSearch';
import { validate, validateQuery, validateSearchFilters } from '../middleware/validation';
import { discussionTitleLimiter, relatedContextLimiter } from '../middleware/rateLimiters';
import {
  vespaSearchQuerySchema,
  queryIntentQuerySchema,
  relatedContextBodySchema,
} from '../validators/vespaSearchValidator';
import { queryIntentHandler } from '../services/queryIntent/handler';
import { relatedContextHandler } from '../services/relatedContext/handler';
import { discussionTitleHandler } from '../services/discussionTitle/handler';

/**
 * Mounted at /api/vespaSearch (user login) and /api/vespaSearch/claw (user or app). For the user
 * mount, GET / and GET /intent are typed routes now (api.vespaSearch, mounted first), so these
 * two serve only the /claw mount (and the trailing-slash address). GET /schema is a typed route
 * (api.vespaSearch.schema), for the user mount only.
 */
const router = Router();
/**
 * The composer's lookup, apart from `router`: that one is also mounted under
 * /api/vespaSearch/claw for installed apps acting as a user, and a draft classifier
 * built for someone typing isn't theirs. This one is mounted at
 * /api/vespaSearch/related only, behind user login.
 */
export const relatedContextRouter = Router();
export const discussionTitleRouter = Router();

/**
 * @route GET /api/vespaSearch
 * @desc Vespa search across all indexed documents
 * @access Private
 * @param {string} q - Search query (required)
 * @param {string} apps - Comma-separated apps to search: slack,ticket,user (optional, default: slack,ticket,user)
 * @param {number} offset - Pagination offset (optional, default: 0)
 * @param {number} limit - Results per page (optional, default: 20, max: 100)
 * @param {string} rankProfile - Vespa rank profile to use (optional)
 * @param {string} type - Filter by type: messages|attachments|channels|tickets (optional)
 * @param {string} from - Filter by user ID(s) - comma-separated (optional)
 * @param {string} in - Filter by channel ID(s) - comma-separated (optional)
 * @param {string} projectId - Filter by project ID(s) - comma-separated (optional)
 * @param {string} status - Filter by ticket status(es) - comma-separated (optional)
 * @param {string} ticketId - Filter by specific ticket ID(s) - comma-separated (optional)
 * @param {string} priority - Filter by priority: HIGH|MEDIUM|LOW|CRITICAL (optional)
 * @param {string} board - Filter by board name (optional)
 * @param {string} tags - Filter by tags - comma-separated (optional)
 * @param {string} entity - Filter by entity name(s) - comma-separated, AND-ed (optional)
 * @param {string} hasLink - "true"|"false": chat messages with / without links (optional)
 * @param {string} before - Created before date (optional)
 * @param {string} after - Created after date (optional)
 * @param {string} on - Created on specific date (optional)
 * @param {string} range - Time keyword filter (optional)
 * @param {string} stage - Filter by ticket stage (optional)
 * @param {string} assignee - Filter by assigned user ID (optional)
 * @param {boolean} filterOnly - Enable filter-only mode (no query text required) (optional)
 * @param {boolean} includeDebugInfo - Include debug info in response (optional)
 * @param {boolean} searchId - searchId (optional)
 * @param {string} presentationSummary - Vespa presentation.summary profile, e.g. "lean" (optional, defaults to "lean")
 */
router.get('/', validateQuery(vespaSearchQuerySchema), validateSearchFilters(), trackHttpHandler(searchHandler));

/**
 * @route GET /api/vespaSearch/intent
 * @desc Classifies a cmd+K query as a keyword lookup ('lexical') or a question that needs
 *       AI ('ai'). Called alongside search, never inside it, so a slow classifier can't
 *       delay results. `data` is null when there is no verdict (feature off, clearly
 *       lexical, or the classifier failed); the client treats that as lexical.
 * @access Private
 * @param {string} q - The query text (required)
 */
router.get('/intent', validateQuery(queryIntentQuerySchema), trackHttpHandler(queryIntentHandler));

/**
 * @route POST /api/vespaSearch/related
 * @desc What the chat composer's draft relates to: threads, tickets, canvases and calls
 *       where it is answered, was asked before, or was discussed. `data` is null only
 *       when the feature is off for the user; a lookup that fails is
 *       `{ items: [], failed: true }`.
 *       Dropping the request (the user typed on) stops the work behind it. POST so the
 *       unsent draft never lands in a URL.
 * @access Private
 * @body {string} text - The draft (required)
 * @body {string} conversationId - The thread being replied in (optional)
 */
relatedContextRouter.post(
  '/',
  trackHttpHandler(relatedContextLimiter),
  validate(relatedContextBodySchema),
  trackHttpHandler(relatedContextHandler)
);

discussionTitleRouter.post(
  '/',
  trackHttpHandler(discussionTitleLimiter),
  validate(relatedContextBodySchema),
  trackHttpHandler(discussionTitleHandler)
);

export default router;
